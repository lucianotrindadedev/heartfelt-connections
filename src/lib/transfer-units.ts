// Transferência de atendimento para outra loja/unidade (agente "central").
//
// Uma central atende o lead e, quando o atendimento precisa seguir com uma loja
// específica, TRANSFERE: a IA para de responder esse contato, a loja recebe um
// alerta no WhatsApp dela com o resumo do atendimento, o grupo de alertas também,
// e o Leads360 registra a transferência com a loja de destino. Era o workflow
// n8n "06. Transferir Atendimento" (Game Point).
//
// Diferença proposital em relação ao n8n: lá a IA DIGITAVA o telefone da loja a
// partir do prompt (um dígito errado e o alerta ia para outra pessoa). Aqui a IA
// só escolhe o NOME da loja, entre as cadastradas no painel; o WhatsApp sai do
// cadastro.
//
// Cadastro: agents.settings.transfer_units_json = JSON de
//   [{ "nome": "Madureira Shopping", "whatsapp": "21970672747", "observacao": "Zona Norte" }]

export interface TransferUnit {
  name: string;
  /** Só dígitos, com 55 (formato do número para a Evolution). */
  phone: string;
  /** Quando usar esta loja (bairros, regiões, serviços) — vai para o prompt. */
  hint: string;
}

/** Etiqueta aplicada no contato transferido (além de "IA Desligada"). */
export const TRANSFER_TAG = "Transferido";

/** Chave em agents.settings. */
export const TRANSFER_UNITS_SETTING = "transfer_units_json";

/** WhatsApp em dígitos com DDI 55; null se não parecer telefone BR. */
export function normalizeUnitPhone(raw: unknown): string | null {
  const d = String(raw ?? "").replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) return `55${d}`;
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) return d;
  return null;
}

/** Lê o cadastro; ignora linhas sem nome ou com WhatsApp inválido. */
export function parseTransferUnits(raw: string | null | undefined): TransferUnit[] {
  if (!raw?.trim()) return [];
  let arr: unknown;
  try {
    arr = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(arr)) return [];
  const out: TransferUnit[] = [];
  for (const it of arr) {
    if (!it || typeof it !== "object") continue;
    const o = it as Record<string, unknown>;
    const name = String(o.nome ?? o.name ?? "").trim();
    const phone = normalizeUnitPhone(o.whatsapp ?? o.phone);
    if (!name || !phone) continue;
    out.push({ name, phone, hint: String(o.observacao ?? o.hint ?? "").trim() });
  }
  return out;
}

/** Serializa para agents.settings (formato do painel). */
export function serializeTransferUnits(units: { name: string; phone: string; hint?: string }[]): string {
  return JSON.stringify(
    units.map((u) => ({ nome: u.name.trim(), whatsapp: u.phone.trim(), observacao: (u.hint ?? "").trim() })),
  );
}

function norm(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * A loja que a IA pediu. Nome exato (sem acento/caixa) primeiro; senão, uma
 * única loja cujo nome contenha o pedido (ou vice-versa). Ambíguo ou inexistente
 * → null: melhor cair na escalada comum do que alertar a loja errada.
 */
export function resolveTransferUnit(
  units: TransferUnit[],
  requested: string | null | undefined,
): TransferUnit | null {
  const r = norm(requested ?? "");
  if (!r || units.length === 0) return null;
  const exact = units.filter((u) => norm(u.name) === r);
  if (exact.length === 1) return exact[0]!;
  const partial = units.filter((u) => {
    const n = norm(u.name);
    return n.includes(r) || r.includes(n);
  });
  return partial.length === 1 ? partial[0]! : null;
}

/** Lojas citadas pelo nome num texto livre (nome inteiro, ou sem "Shopping"). */
function lojasCitadas(units: TransferUnit[], texto: string | null | undefined): TransferUnit[] {
  const t = ` ${norm(texto ?? "")} `;
  if (t.trim() === "") return [];
  return units.filter((u) => {
    const n = norm(u.name);
    const curto = n.replace(/\bshopping\b/g, " ").replace(/\s+/g, " ").trim();
    return t.includes(` ${n} `) || (curto !== n && curto.length >= 6 && t.includes(` ${curto} `));
  });
}

export interface LojaConhecida {
  unit: TransferUnit;
  /** De onde veio a loja (telemetria). */
  fonte: "motivo_unidade" | "custom_fields" | "resposta" | "motivo" | "agenda";
}

/**
 * Escalada sem loja numa central, mas a conversa já diz qual é a loja. A IA
 * escreve "vou te passar com a equipe da unidade Madureira Shopping" e preenche
 * o resumo com "📍 Unidade: Madureira Shopping", mas esquece o transfer_unit;
 * aí o alerta ia para o suporte geral em vez da loja (Game Point, 26/11–01/12:
 * 13 de 17 escaladas gerais já tinham a loja). Ordem de confiança: linha
 * "Unidade:" do resumo, campo unidade/loja coletado, loja citada na resposta,
 * loja citada no resumo, agenda escolhida. Cada fonte só vale se apontar UMA
 * loja; nenhuma fonte clara → null (segue a escalada geral).
 */
export function lojaJaConhecida(
  units: TransferUnit[],
  ctx: {
    reason?: string | null;
    reply?: string | null;
    customFields?: Record<string, unknown> | null;
    selectedAgenda?: string | null;
  },
): LojaConhecida | null {
  if (units.length === 0) return null;
  const linha = /unidade\s*:\s*([^|\n]+)/i.exec(ctx.reason ?? "")?.[1];
  const daLinha = resolveTransferUnit(units, linha) ?? unica(lojasCitadas(units, linha));
  if (daLinha) return { unit: daLinha, fonte: "motivo_unidade" };

  const campos = Object.entries(ctx.customFields ?? {})
    .filter(([k]) => /unidade|loja/i.test(k))
    .map(([, v]) => resolveTransferUnit(units, String(v ?? "")))
    .filter((u): u is TransferUnit => !!u);
  const doCampo = unica(campos);
  if (doCampo) return { unit: doCampo, fonte: "custom_fields" };

  const daResposta = unica(lojasCitadas(units, ctx.reply));
  if (daResposta) return { unit: daResposta, fonte: "resposta" };

  const doMotivo = unica(lojasCitadas(units, ctx.reason));
  if (doMotivo) return { unit: doMotivo, fonte: "motivo" };

  const daAgenda = resolveTransferUnit(units, ctx.selectedAgenda);
  if (daAgenda) return { unit: daAgenda, fonte: "agenda" };
  return null;
}

function unica(lista: TransferUnit[]): TransferUnit | null {
  const nomes = new Set(lista.map((u) => u.name));
  return nomes.size === 1 ? lista[0]! : null;
}

/** Bloco do prompt com as lojas e como transferir. Vazio sem lojas cadastradas. */
export function buildTransferUnitsPromptBlock(units: TransferUnit[]): string {
  if (units.length === 0) return "";
  const lista = units.map((u) => `- ${u.name}${u.hint ? ` — ${u.hint}` : ""}`).join("\n");
  return `# TRANSFERÊNCIA PARA OUTRA LOJA

Este atendimento é de uma CENTRAL. Quando o atendimento precisar seguir com uma loja específica (siga as regras do prompt do proprietário sobre quando e para qual loja transferir), TRANSFIRA:
- next_stage="ESCALATED";
- lead_data_patch.transfer_unit = o nome EXATO de uma das lojas abaixo;
- lead_data_patch.escalation_reason = resumo curto para a loja (o que o lead quer, datas, quantidade, dados já coletados).
No reply, avise o lead que a equipe da loja vai continuar o atendimento por aqui. Depois de transferir, a IA não responde mais este contato.

Lojas disponíveis:
${lista}

Nunca transfira para uma loja fora desta lista.`;
}
