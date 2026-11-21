// Contagem de ofertas do culto: soma espécie + Pix, registra a contagem e cria o lançamento de entrada.
import { ModoContagem, Prisma, TipoMovimento } from "@prisma/client";
import type { ContagemCaixa } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { exigir, type UsuarioAtual } from "@/lib/auth";
import { formatarBRL, VALOR_MAXIMO } from "@/lib/dinheiro";
import { formatarDataBR, hojeSP } from "@/lib/datas";
import { NaoEncontrado, RegraDeNegocio, Validacao } from "@/lib/erros";
import { registrarLog } from "@/lib/log";
import { PAGINA_MAXIMA } from "@/lib/paginacao";
import { rastrearServidor } from "./metricas";
import { criarLancamento } from "./lancamentos";
import { esquemaDataOpcional, esquemaId, esquemaTextoOpcional, esquemaValor, validar } from "./comum";

export const CATEGORIA_OFERTA_CULTO = "Oferta de Culto";
export const MSG_CONTAGEM_NAO_ENCONTRADA = "Contagem não encontrada";
export const MSG_SEM_QUANTIDADE = "Informe ao menos uma quantidade ou um Pix";
export const MSG_VALOR_ACIMA_LIMITE = "O valor total passou do limite permitido";
export const PIX_MAXIMOS = 500;
export const ITENS_POR_PAGINA_CONTAGENS = 20;
export const QUANTIDADE_MAXIMA = 100_000;

export type Denominacao = { centavos: number; rotulo: string; tipo: "cedula" | "moeda" };

const denominacao = (centavos: number, tipo: Denominacao["tipo"]): Denominacao => ({
  centavos,
  rotulo: formatarBRL(new Prisma.Decimal(centavos).div(100)),
  tipo,
});

/** Em ordem decrescente: cédulas de R$ 200 a R$ 2, moedas de R$ 1,00 a R$ 0,01. */
export const DENOMINACOES: readonly Denominacao[] = Object.freeze([
  ...[20000, 10000, 5000, 2000, 1000, 500, 200].map((c) => denominacao(c, "cedula")),
  ...[100, 50, 25, 10, 5, 1].map((c) => denominacao(c, "moeda")),
]);
const POR_CENTAVOS = new Map(DENOMINACOES.map((d) => [d.centavos, d]));

export type ItemContagem = { denominacaoCentavos: number; quantidade: number };

export type DadosEsperado = { modo: ModoContagem; contaId: string; data?: string };

/** `pix`: um valor em reais por Pix recebido, como digitado ("12,50"). */
export type DadosContagem = DadosEsperado & { itens: ItemContagem[]; pix?: string[]; observacao?: string };

export type FiltroContagens = { contaId?: string; de?: string; ate?: string; pagina?: number };

export type ContagemListada = {
  id: string;
  modo: ModoContagem;
  contaId: string;
  conta: string;
  data: string | null;
  totalContado: Prisma.Decimal;
  totalPix: Prisma.Decimal;
  esperado: Prisma.Decimal;
  diferenca: Prisma.Decimal;
  observacao: string | null;
  criadoPor: string;
  criadoEm: Date;
};

export type ItemContagemDetalhado = ItemContagem & {
  rotulo: string;
  tipo: Denominacao["tipo"];
  subtotal: Prisma.Decimal;
};

export type ContagemDetalhada = ContagemListada & { itens: ItemContagemDetalhado[]; pix: Prisma.Decimal[] };

// ------------------------------------------------------------- Validação

const esquemaItens = z
  .array(
    z.object({
      denominacaoCentavos: z
        .number({ error: "Denominação inválida" })
        .refine((c) => POR_CENTAVOS.has(c), "Denominação inválida"),
      quantidade: z
        .number({ error: "Quantidade inválida" })
        .int("Quantidade inválida")
        .min(0, "Quantidade inválida")
        .max(QUANTIDADE_MAXIMA, "Quantidade inválida"),
    }),
    { error: "Itens inválidos" },
  )
  .superRefine((itens, ctx) => {
    const vistos = new Set<number>();
    for (const i of itens) {
      if (vistos.has(i.denominacaoCentavos)) {
        ctx.addIssue({ code: "custom", message: "Denominação repetida", params: { regra: "repetida" } });
        return;
      }
      vistos.add(i.denominacaoCentavos);
    }
  });

const esquemaModo = z.enum(Object.values(ModoContagem) as [ModoContagem, ...ModoContagem[]], {
  error: "Modo de contagem inválido",
});

const esquemaEsperado = z.object({
  modo: esquemaModo,
  contaId: esquemaId("Informe a conta"),
  data: esquemaDataOpcional,
});

const esquemaContagem = esquemaEsperado.extend({
  itens: esquemaItens,
  pix: z.array(esquemaValor, { error: "Pix inválido" }).max(PIX_MAXIMOS, "Pix demais nesta contagem").optional(),
  observacao: esquemaTextoOpcional,
});

const CAMPOS_FORM = { contaId: "conta" };

const esquemaFiltro = z.object({
  contaId: esquemaTextoOpcional,
  de: esquemaDataOpcional,
  ate: esquemaDataOpcional,
  pagina: z
    .number({ error: "Página inválida" })
    .int("Página inválida")
    .min(1, "Página inválida")
    .max(PAGINA_MAXIMA, "Página inválida")
    .default(1),
});

/** Data da oferta: data informada (padrão hoje, nunca futura). */
function dataDaContagem(data: Date | undefined): Date {
  const hoje = hojeSP();
  if (!data) return hoje;
  if (data > hoje) throw new Validacao("A data não pode ser futura", { campo: "data", regra: "futura" });
  return data;
}

// --------------------------------------------------------------- Cálculo

const somarItens = (itens: ItemContagem[]) =>
  itens
    .reduce(
      (acc, i) => acc.add(new Prisma.Decimal(i.denominacaoCentavos).mul(i.quantidade)),
      new Prisma.Decimal(0),
    )
    .div(100);

/** Total em reais. Puro; quantidades inteiras de 0 a 100000, denominações da lista, sem repetição. */
export function calcularTotal(itens: ItemContagem[]): Prisma.Decimal {
  return somarItens(validar(z.object({ itens: esquemaItens }), { itens }).itens);
}

// ------------------------------------------------------------- Registro

export async function registrarContagem(ator: UsuarioAtual | null, d: DadosContagem): Promise<ContagemCaixa> {
  const quem = exigir(ator, "financeiro.lancar");
  const v = validar(esquemaContagem, d, { campos: CAMPOS_FORM });
  const data = dataDaContagem(v.data);
  const itens = v.itens.filter((i) => i.quantidade > 0);
  const pix = v.pix ?? [];
  if (itens.length === 0 && pix.length === 0) {
    throw new Validacao(MSG_SEM_QUANTIDADE, { campo: "itens", regra: "obrigatorio" });
  }

  const totalContado = somarItens(itens);
  const totalPix = pix.reduce((acc, p) => acc.add(p), new Prisma.Decimal(0));
  const totalOferta = totalContado.add(totalPix);

  if (totalPix.gt(VALOR_MAXIMO) || totalOferta.gt(VALOR_MAXIMO)) {
    throw new Validacao(MSG_VALOR_ACIMA_LIMITE, { campo: "pix", regra: "acima_limite" });
  }

  const categoriaOferta = await prisma.categoria.findFirst({
    where: { nome: CATEGORIA_OFERTA_CULTO, tipo: TipoMovimento.ENTRADA, ativa: true },
    select: { id: true },
  });
  if (!categoriaOferta) {
    throw new RegraDeNegocio(`Categoria "${CATEGORIA_OFERTA_CULTO}" não encontrada ou inativa`, {
      regra: "categoria_oferta_ausente",
    });
  }

  const dataBR = formatarDataBR(data);
  const valorFormatadoBR = totalOferta.toFixed(2).replace(".", ",");

  return prisma.$transaction(async (tx) => {
    const conta = await tx.conta.findUnique({ where: { id: v.contaId }, select: { ativa: true } });
    if (!conta) throw new NaoEncontrado("Conta não encontrada");
    if (!conta.ativa) throw new RegraDeNegocio("Conta inativa", { campo: "conta", regra: "inativo" });

    const c = await tx.contagemCaixa.create({
      data: {
        modo: v.modo,
        contaId: v.contaId,
        data,
        totalContado,
        totalPix,
        esperado: totalOferta,
        diferenca: new Prisma.Decimal(0),
        observacao: v.observacao ?? null,
        criadoPorId: quem.id,
        itens: { create: itens.map((i) => ({ denominacaoCentavos: i.denominacaoCentavos, quantidade: i.quantidade })) },
        pix: { create: pix.map((valor, ordem) => ({ ordem, valor })) },
      },
    });

    await criarLancamento(quem, {
      tipo: TipoMovimento.ENTRADA,
      valor: valorFormatadoBR,
      categoriaId: categoriaOferta.id,
      contaId: v.contaId,
      descricao: v.observacao || `${CATEGORIA_OFERTA_CULTO} (${dataBR})`,
      dataVencimento: dataBR,
      realizado: true,
      dataRealizacao: dataBR,
    });

    await registrarLog(tx, {
      usuarioId: quem.id,
      entidade: "Contagem",
      entidadeId: c.id,
      acao: "REGISTROU_CONTAGEM",
      valorNovo: `Espécie ${formatarBRL(totalContado)} · Pix ${formatarBRL(totalPix)} · Total lançado ${formatarBRL(totalOferta)}`,
    });
    await rastrearServidor(tx, quem, "contagem_registrada", { modo: v.modo, divergente: false });
    return c;
  });
}

// --------------------------------------------------------------- Leitura

const incluirNomes = {
  conta: { select: { nome: true } },
  criadoPor: { select: { nome: true } },
} satisfies Prisma.ContagemCaixaInclude;

type ContagemComNomes = Prisma.ContagemCaixaGetPayload<{ include: typeof incluirNomes }>;

const paraListada = (c: ContagemComNomes): ContagemListada => ({
  id: c.id,
  modo: c.modo,
  contaId: c.contaId,
  conta: c.conta.nome,
  data: c.modo === ModoContagem.CULTO ? formatarDataBR(c.data) : null,
  totalContado: c.totalContado,
  totalPix: c.totalPix,
  esperado: c.esperado,
  diferenca: c.diferenca,
  observacao: c.observacao,
  criadoPor: c.criadoPor.nome,
  criadoEm: c.criadoEm,
});

export async function listarContagens(
  ator: UsuarioAtual | null,
  filtro: FiltroContagens,
): Promise<{ itens: ContagemListada[]; total: number }> {
  exigir(ator, "financeiro.ver");
  const f = validar(esquemaFiltro, filtro ?? {});
  const where: Prisma.ContagemCaixaWhereInput = {
    ...(f.contaId ? { contaId: f.contaId } : {}),
    ...(f.de || f.ate ? { data: { ...(f.de ? { gte: f.de } : {}), ...(f.ate ? { lte: f.ate } : {}) } } : {}),
  };
  const [itens, total] = await Promise.all([
    prisma.contagemCaixa.findMany({
      where,
      include: incluirNomes,
      orderBy: [{ criadoEm: "desc" }, { id: "desc" }],
      skip: (f.pagina - 1) * ITENS_POR_PAGINA_CONTAGENS,
      take: ITENS_POR_PAGINA_CONTAGENS,
    }),
    prisma.contagemCaixa.count({ where }),
  ]);
  return { itens: itens.map(paraListada), total };
}

export async function obterContagem(ator: UsuarioAtual | null, id: string): Promise<ContagemDetalhada> {
  exigir(ator, "financeiro.ver");
  const c = await prisma.contagemCaixa.findUnique({
    where: { id },
    include: { ...incluirNomes, itens: { orderBy: { denominacaoCentavos: "desc" } }, pix: { orderBy: { ordem: "asc" } } },
  });
  if (!c) throw new NaoEncontrado(MSG_CONTAGEM_NAO_ENCONTRADA);
  return {
    ...paraListada(c),
    pix: c.pix.map((p) => p.valor),
    itens: c.itens.map((i) => {
      const den = POR_CENTAVOS.get(i.denominacaoCentavos);
      return {
        denominacaoCentavos: i.denominacaoCentavos,
        quantidade: i.quantidade,
        rotulo: den?.rotulo ?? formatarBRL(new Prisma.Decimal(i.denominacaoCentavos).div(100)),
        tipo: den?.tipo ?? (i.denominacaoCentavos >= 200 ? "cedula" : "moeda"),
        subtotal: new Prisma.Decimal(i.denominacaoCentavos).mul(i.quantidade).div(100),
      };
    }),
  };
}