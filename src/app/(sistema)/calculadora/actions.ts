"use server";

// Server Actions da calculadora de ofertas. Cada uma obtém o ator da sessão (R16) e devolve
// `{ ok, ... }` ou `{ erro, campo?, regra? }`; os serviços decidem as permissões.
import { type ResultadoAcao } from "@/lib/acoes";
import { executar } from "@/lib/executar-acao";
import { registrarContagem, type DadosContagem } from "@/lib/services/contagens";

export async function registrarContagemAction(dados: DadosContagem): Promise<ResultadoAcao<{ id: string }>> {
  return executar(async (ator) => ({ id: (await registrarContagem(ator, dados)).id }));
}