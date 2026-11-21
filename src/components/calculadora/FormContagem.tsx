"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { registrarContagemAction } from "@/app/(sistema)/calculadora/actions";
import {
  calcularTotalCentavos,
  contaPadraoId,
  DENOMINACOES_CLIENTE,
  destinoErroContagem,
  formatarCentavos,
  somarPixCentavos,
  valorDigitadoParaCentavos,
} from "@/lib/calculadora";
import { normalizarValorDigitado } from "@/lib/form-lancamento";
import { rastrear } from "@/lib/metricas/cliente";
import { CampoData } from "../CampoData";
import { Alerta } from "../ui/Alerta";
import { Botao } from "../ui/Botao";
import { BORDA_OK, CLASSE_INPUT } from "../ui/estilos";
import { Selecao } from "../ui/Selecao";

type Props = { contas: { id: string; nome: string; tipo: string }[]; hoje: string };

const MAXIMO = 100_000;
const CAMPO_TELA: Record<string, string> = { contaId: "conta" };

export function FormContagem({ contas, hoje }: Props) {
  const router = useRouter();
  const idObs = useId();
  const [contaId, setContaId] = useState(() => contaPadraoId(contas));
  const [data, setData] = useState(hoje);
  const [qtd, setQtd] = useState<Record<number, number>>({});
  const [pix, setPix] = useState<string[]>([""]);
  const focarPix = useRef<number | null>(null);
  const [observacao, setObservacao] = useState("");
  const [erros, setErros] = useState<Record<string, string>>({});
  const [erroGeral, setErroGeral] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  const itens = useMemo(
    () => DENOMINACOES_CLIENTE.map((d) => ({ denominacaoCentavos: d.centavos, quantidade: qtd[d.centavos] ?? 0 })),
    [qtd],
  );
  const contado = calcularTotalCentavos(itens);
  const totalPix = somarPixCentavos(pix);
  const totalOferta = contado + totalPix;

  useEffect(() => {
    if (focarPix.current === null) return;
    document.getElementById(`pix-${focarPix.current}`)?.focus();
    focarPix.current = null;
  }, [pix.length]);

  const adicionarPix = () => {
    focarPix.current = pix.length;
    setPix((p) => [...p, ""]);
  };
  const removerPix = (i: number) => setPix((p) => (p.length === 1 ? [""] : p.filter((_, j) => j !== i)));
  const aoTeclarPix = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    adicionarPix();
  };

  const definir = (centavos: number, n: number) =>
    setQtd((q) => ({ ...q, [centavos]: Math.min(MAXIMO, Math.max(0, Math.trunc(n) || 0)) }));

  async function aoEnviar(e: FormEvent) {
    e.preventDefault();
    if (enviando) return;
    const pixPreenchidos = pix.filter((v) => v.trim() !== "");
    if (pixPreenchidos.some((v) => valorDigitadoParaCentavos(v) === null)) {
      setErros({ pix: "Confira os valores de Pix: há um valor inválido" });
      return;
    }

    setEnviando(true);
    setErros({});
    setErroGeral(null);

    try {
      const r = await registrarContagemAction({
        modo: "CULTO",
        contaId,
        data,
        itens: itens.filter((i) => i.quantidade > 0),
        pix: pixPreenchidos,
        ...(observacao.trim() ? { observacao: observacao.trim() } : {}),
      });
      if (!r.ok) {
        if (r.campo || r.regra) rastrear("erro_validacao", { campo: r.campo ?? "geral", regra: r.regra ?? "outra" });
        if (r.inesperado) rastrear("erro_inesperado", { campo: "contagem" });
        const visiveis = ["conta", "pix", "data", "observacao"];
        const destino = destinoErroContagem(r, visiveis, CAMPO_TELA);
        if (destino.campo) setErros({ [destino.campo]: destino.mensagem });
        else setErroGeral(destino.mensagem);
        return;
      }
      router.push(`/calculadora/${r.id}?salvo=1`);
    } catch {
      rastrear("erro_inesperado", { campo: "contagem" });
      setErroGeral("Algo deu errado, tente novamente");
    } finally {
      setEnviando(false);
    }
  }

  const secao = (titulo: string, tipo: "cedula" | "moeda") => (
    <section aria-label={titulo} className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
      <h2 className="px-1 pb-1 text-base font-semibold text-slate-900">{titulo}</h2>
      <ul className="divide-y divide-slate-100">
        {DENOMINACOES_CLIENTE.filter((d) => d.tipo === tipo).map((d) => {
          const q = qtd[d.centavos] ?? 0;
          const idCampo = `qtd-${d.centavos}`;
          return (
            <li key={d.centavos} className="flex items-center gap-2 py-1.5">
              <label htmlFor={idCampo} className="w-[4.5rem] shrink-0 text-sm font-semibold text-slate-800 tabular-nums">
                {d.rotulo}
              </label>
              <button
                type="button"
                aria-label={`Diminuir ${d.rotulo}`}
                onClick={() => definir(d.centavos, q - 1)}
                disabled={q <= 0}
                className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-2xl font-bold text-slate-800 hover:bg-slate-200 disabled:opacity-40"
              >
                <span aria-hidden="true">−</span>
              </button>
              <input
                id={idCampo}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                maxLength={6}
                value={q === 0 ? "" : String(q)}
                placeholder="0"
                onChange={(ev) => definir(d.centavos, Number(ev.target.value.replace(/\D/g, "")))}
                onFocus={(ev) => ev.target.select()}
                className="h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-1 text-center text-lg font-semibold tabular-nums text-slate-900 focus-visible:border-marca-600 focus-visible:outline-2 focus-visible:outline-marca-600"
              />
              <button
                type="button"
                aria-label={`Aumentar ${d.rotulo}`}
                onClick={() => definir(d.centavos, q + 1)}
                disabled={q >= MAXIMO}
                className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-marca-600 text-2xl font-bold text-white hover:bg-marca-700 disabled:opacity-40"
              >
                <span aria-hidden="true">+</span>
              </button>
              <span className="w-[5.5rem] shrink-0 text-right text-sm tabular-nums text-slate-700" aria-label={`Subtotal de ${d.rotulo}`}>
                {formatarCentavos(q * d.centavos)}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );

  return (
    <form onSubmit={aoEnviar} className="flex flex-col gap-4 pb-44" noValidate>
      {erroGeral ? <Alerta tipo="erro">{erroGeral}</Alerta> : null}

      <Selecao rotulo="Conta" name="conta" value={contaId} onChange={(e) => setContaId(e.target.value)} erro={erros.conta}>
        {contas.map((c) => (
          <option key={c.id} value={c.id}>
            {c.nome}
          </option>
        ))}
      </Selecao>
      <CampoData rotulo="Data do culto" value={data} onChange={setData} erro={erros.data} />
      <p className="text-sm text-slate-600">
        Conte cédulas, moedas e Pix do culto. Ao registrar, o total (espécie + Pix) entra na conta escolhida em Oferta de Culto.
      </p>

      {secao("Cédulas", "cedula")}
      {secao("Moedas", "moeda")}

      <section aria-label="Pix" className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
        <h2 className="px-1 text-base font-semibold text-slate-900">Pix</h2>
        <p className="px-1 pb-2 text-sm text-slate-600">Um valor para cada Pix recebido no culto.</p>
        <ul className="flex flex-col gap-2">
          {pix.map((valor, i) => (
            <li key={i} className="flex items-center gap-2">
              <label htmlFor={`pix-${i}`} className="w-[3.5rem] shrink-0 text-sm font-semibold text-slate-800 tabular-nums">
                Pix {i + 1}
              </label>
              <input
                id={`pix-${i}`}
                type="text"
                inputMode="decimal"
                enterKeyHint="next"
                autoComplete="off"
                placeholder="0,00"
                value={valor}
                onChange={(ev) => {
                  const novo = normalizarValorDigitado(ev.target.value);
                  setPix((p) => p.map((v, j) => (j === i ? novo : v)));
                }}
                onKeyDown={aoTeclarPix}
                aria-invalid={valor.trim() !== "" && valorDigitadoParaCentavos(valor) === null ? true : undefined}
                className={`${CLASSE_INPUT} ${BORDA_OK} h-11 min-w-0 flex-1 text-lg font-semibold tabular-nums`}
              />
              <button
                type="button"
                aria-label={`Remover Pix ${i + 1}`}
                onClick={() => removerPix(i)}
                className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-xl font-bold text-slate-800 hover:bg-slate-200"
              >
                <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
        {erros.pix ? <p className="mt-2 px-1 text-sm text-red-700">{erros.pix}</p> : null}
        <button
          type="button"
          onClick={adicionarPix}
          className="mt-2 min-h-11 w-full rounded-lg bg-white text-sm font-semibold text-marca-900 ring-1 ring-slate-300 hover:bg-slate-50"
        >
          Adicionar outro Pix
        </button>
      </section>

      <div className="flex flex-col gap-1">
        <label htmlFor={idObs} className="text-sm font-medium text-slate-800">
          Observação (opcional)
        </label>
        <textarea
          id={idObs}
          rows={2}
          maxLength={500}
          value={observacao}
          onChange={(e) => setObservacao(e.target.value)}
          className={`${CLASSE_INPUT} py-2 ${BORDA_OK}`}
        />
      </div>

      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 px-4 py-2 backdrop-blur lg:left-64 lg:px-8">
        <div className="mx-auto flex max-w-xl flex-col gap-2">
          <dl className="grid grid-cols-3 gap-x-2 text-center">
            <div>
              <dt className="text-xs text-slate-600">Espécie</dt>
              <dd className="text-sm font-bold tabular-nums text-slate-900">{formatarCentavos(contado)}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-600">Pix</dt>
              <dd className="text-sm font-bold tabular-nums text-slate-900">{formatarCentavos(totalPix)}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-600">Total da oferta</dt>
              <dd className="text-sm font-bold tabular-nums text-marca-700">{formatarCentavos(totalOferta)}</dd>
            </div>
          </dl>
          <Botao type="submit" disabled={enviando} className="w-full">
            {enviando ? "Registrando e lançando…" : "Registrar oferta no caixa"}
          </Botao>
        </div>
      </div>
    </form>
  );
}