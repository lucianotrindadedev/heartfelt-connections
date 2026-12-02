// Atendimento em que a conversa COMERCIAL é da equipe, não da IA.
//
// Caso real (Amazing CCZ, escola, out–dez/2026): a IA marcava a visita
// presencial sem que a família soubesse o valor ("a consultora apresenta os
// valores na visita"). Os pais chegavam, ouviam o preço e iam embora; vinham
// famílias atrás de bolsa e crianças neurodivergentes que a escola só aceita
// dentro de uma cota por turma. Em 14 visitas marcadas pela IA, nenhuma teve o
// valor apresentado antes — e em 7 o lead TINHA pedido o valor. O prompt mandava
// escalar na 2ª pergunta de valor; o modelo não escalou em 17 de 22 casos.
//
// O processo da escola: a IA levanta a necessidade, coleta os dados, apresenta a
// escola e a série; valores, bolsa, neurodivergência e a própria visita ficam
// com a consultora, que passa o valor pelo WhatsApp e SÓ DEPOIS agenda.
//
// Três travas, cada uma ligada por uma opção do agente (agents.settings):
//
// 1. `agenda_so_apos_valores = "true"`: a agenda fica fechada para a IA até a
//    equipe apresentar valores NESTA conversa (mensagem da equipe com "R$ 1.234").
//    Sem agenda, o qualifier não oferta horário e o scheduler nunca roda.
// 2. Na mesma opção: o lead tocou num assunto da equipe (valores, bolsa/desconto,
//    neurodivergência, pedido de visita) e a IA já respondeu 2 vezes sem passar
//    para a equipe → a passagem é forçada. As 2 respostas são a folga para a IA
//    coletar o que falta (série, período, nível de suporte, laudo).
// 3. `pausar_quando_equipe_assume = "true"`: a equipe escreveu para o lead numa
//    conversa que a IA conduzia → a IA se cala (etiqueta "IA Desligada"). O
//    comando de pausa ("Olá!") só vale por cópia exata, e a consultora abre com
//    "Olá Fulana, boa tarde! … darei continuidade" — a IA seguia respondendo e
//    chegou a dizer "valores só na visita" para quem tinha pedido o valor a ela.
//
// PURO: sem I/O.

import { classifyStaffMessage, isHumanStaffMessage, type HistoryMsg } from "./human-messages";
import { isPlatformNotice } from "@/lib/platform-notice";

export const AGENDA_SO_APOS_VALORES_SETTING = "agenda_so_apos_valores";
export const PAUSAR_QUANDO_EQUIPE_ASSUME_SETTING = "pausar_quando_equipe_assume";

/** Quantas respostas da IA o lead espera, depois de tocar no assunto, até a passagem forçada. */
export const RESPOSTAS_ANTES_DO_REPASSE = 2;

function ligado(settings: Record<string, unknown> | null | undefined, chave: string): boolean {
  return (
    String(settings?.[chave] ?? "")
      .trim()
      .toLowerCase() === "true"
  );
}

export function agendaSoAposValoresLigada(settings: Record<string, unknown> | null | undefined): boolean {
  return ligado(settings, AGENDA_SO_APOS_VALORES_SETTING);
}

export function pausarQuandoEquipeAssumeLigado(
  settings: Record<string, unknown> | null | undefined,
): boolean {
  return ligado(settings, PAUSAR_QUANDO_EQUIPE_ASSUME_SETTING);
}

function normalizar(texto: string): string {
  return (texto ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ");
}

/** Valor em reais escrito pela equipe ("R$ 2.398,00", "R$2398"). */
const VALOR_EM_REAIS_RE = /r\$\s*\d/i;

/** A equipe já apresentou valores nesta conversa (mensagem dela com R$)? */
export function equipeJaApresentouValores(msgs: HistoryMsg[]): boolean {
  return msgs.some(
    (m, i) => VALOR_EM_REAIS_RE.test(m.content ?? "") && isHumanStaffMessage(msgs, i),
  );
}

/** A agenda está fechada para a IA neste turno? */
export function agendaTravadaAteValores(
  settings: Record<string, unknown> | null | undefined,
  msgs: HistoryMsg[],
): boolean {
  return agendaSoAposValoresLigada(settings) && !equipeJaApresentouValores(msgs);
}

export type AssuntoComercial = "valores" | "bolsa" | "neurodivergencia" | "visita";

// "valores" sozinho também é princípio ("valores e princípios", "valores
// humanos") — a lead da Amazing respondeu assim à pergunta do que é importante.
const VALORES_RE =
  /(?<![a-z])(?:valor|preco|precos|mensalidades?|investimento|custo|custa|custam|orcamento|tabela de (?:precos|valores)|formas? de pagamento|parcela(?:s|mento)?|quanto (?:custa|fica|e|sai|seria|cobram)|valores(?!\s+(?:e\s+)?(?:principios|humanos|morais|eticos|cristaos|familiares|da familia|que)))(?![a-z])/;
const VALORES_PRINCIPIOS_RE = /principios e valores/;
const BOLSA_RE = /(?<![a-z])(?:bolsas?|quero bolsa|educa mais|descontos?|desconto de irmaos?|condic(?:ao|oes) especia(?:l|is))(?![a-z])/;
const NEURO_RE =
  /(?<![a-z])(?:autis\w*|tea|tdah|tdh|laudo|laudad[oa]|neurodiverg\w*|neuroatipic\w*|crianca atipica|filh[oa] atipic[oa]|nivel (?:de )?suporte|suporte (?:nivel )?[123]|nivel [123]|altas habilidades|superdota\w*|dislex\w*|discalcul\w*|deficit de atencao|sindrome|deficiencia|mediador[a]?|acompanhante terapeutic[oa]|terapeuta)(?![a-z])/;
const VISITA_RE =
  /(?<![a-z])(?:visita(?!r? (?:a |o )?(?:minha|meu|nossa|nosso) (?:pagina|perfil|site|loja|instagram))|visitar(?! (?:a |o )?(?:minha|meu|nossa|nosso) (?:pagina|perfil|site|loja|instagram))|agendar|agendamento|marcar (?:uma )?(?:visita|horario|conversa)|conhecer (?:a escola|o colegio|pessoalmente|voces|o espaco|a estrutura)|ir conhecer|ir ai|passar ai)(?![a-z])/;

/** Assuntos da equipe comercial citados numa mensagem do lead. */
export function assuntosComerciais(texto: string): AssuntoComercial[] {
  const t = normalizar(texto);
  if (!t.trim()) return [];
  const out: AssuntoComercial[] = [];
  if (VALORES_RE.test(t) && !(VALORES_PRINCIPIOS_RE.test(t) && !/(?<![a-z])valor(?![a-z])/.test(t)))
    out.push("valores");
  if (BOLSA_RE.test(t)) out.push("bolsa");
  if (NEURO_RE.test(t)) out.push("neurodivergencia");
  if (VISITA_RE.test(t)) out.push("visita");
  return out;
}

function ehFalaDoLead(m: HistoryMsg): boolean {
  if (m.role !== "user") return false;
  const meta = m.meta ?? {};
  if (meta.is_echo === true || meta.fallback === true || meta.platform_notice === true) return false;
  const texto = (m.content ?? "").trim();
  return !!texto && !isPlatformNotice(texto);
}

function ehRespostaDaIa(m: HistoryMsg): boolean {
  return m.role === "assistant" && m.meta?.origem === "agente" && !!(m.content ?? "").trim();
}

export interface RepassePendente {
  assuntos: AssuntoComercial[];
  /** Respostas da IA depois da 1ª mensagem do lead com assunto da equipe. */
  respostasDaIaDesde: number;
  /** Trecho da 1ª mensagem que levantou o assunto (para o resumo da equipe). */
  trecho: string;
}

/**
 * O lead levantou assunto da equipe e ainda não foi passado para ela?
 *
 * Só olha o que veio depois da última fala da equipe: se a consultora já falou
 * com o lead e devolveu a conversa, as perguntas antigas foram respondidas por
 * ela — reabri-las forçaria uma passagem que ninguém pediu.
 */
export function repasseComercialPendente(msgs: HistoryMsg[]): RepassePendente | null {
  let inicio = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]!.role === "assistant" && isHumanStaffMessage(msgs, i)) {
      inicio = i + 1;
      break;
    }
  }
  let primeira = -1;
  const assuntos = new Set<AssuntoComercial>();
  for (let i = inicio; i < msgs.length; i++) {
    const m = msgs[i]!;
    if (!ehFalaDoLead(m)) continue;
    const achados = assuntosComerciais(m.content ?? "");
    if (achados.length === 0) continue;
    if (primeira < 0) primeira = i;
    for (const a of achados) assuntos.add(a);
  }
  if (primeira < 0) return null;
  const respostasDaIaDesde = msgs.slice(primeira + 1).filter(ehRespostaDaIa).length;
  return {
    assuntos: [...assuntos],
    respostasDaIaDesde,
    trecho: (msgs[primeira]!.content ?? "").replace(/\s+/g, " ").trim().slice(0, 200),
  };
}

/** Hora de forçar a passagem para a equipe? */
export function deveForcarRepasseComercial(p: RepassePendente | null): boolean {
  return !!p && p.respostasDaIaDesde >= RESPOSTAS_ANTES_DO_REPASSE;
}

const ROTULO: Record<AssuntoComercial, string> = {
  valores: "valores",
  bolsa: "bolsa/desconto",
  neurodivergencia: "neurodivergência/laudo",
  visita: "visita",
};

/** Motivo da escalada para a equipe (vai no alerta). */
export function motivoRepasseComercial(p: RepassePendente, motivoDaIa?: string | null): string {
  const assuntos = p.assuntos.map((a) => ROTULO[a]).join(", ");
  const base = `Conversa comercial com a equipe (${assuntos}). O lead escreveu: "${p.trecho}"`;
  const extra = (motivoDaIa ?? "").trim();
  return extra ? `${extra} | ${base}` : base;
}

/** Resposta ao lead na passagem forçada. Sem pergunta: a equipe continua. */
export function respostaRepasseComercial(p: RepassePendente): string {
  const fala = p.assuntos.includes("valores") || p.assuntos.includes("bolsa")
    ? ", que vai te apresentar os valores e as condições"
    : p.assuntos.includes("visita")
      ? ", que vai organizar a visita com você"
      : "";
  return `Vou passar seu atendimento para a nossa equipe${fala}. Ela continua com você por aqui mesmo, é só aguardar um pouquinho, tá bem?`;
}

/** Linha do ESTADO ATUAL enquanto a agenda está fechada. */
export const LINHA_AGENDA_SO_APOS_VALORES =
  '- 🚫 AGENDA FECHADA PARA VOCÊ: a equipe ainda não apresentou os valores a esta família. Não ofereça, não sugira e não marque visita ou horário, nem diga que os valores são apresentados na visita. Valores, bolsa/desconto, neurodivergência e pedido de visita são da equipe: colete o que o prompt do proprietário manda e passe para a equipe (next_stage="ESCALATED" com escalation_reason resumindo a família).';

/** A apresentação da atendente que assume ("sou a Ana e darei continuidade"). */
const APRESENTACAO_DA_ATENDENTE_RE =
  /(?<![a-z])(?:darei continuidade|dar continuidade|vou dar sequencia|seguirei com (?:o )?(?:seu )?atendimento|sou a [a-z]+ e (?:vou|irei)|aqui e a [a-z]+ (?:da|do|de)|estamos com a ia em teste)(?![a-z])/;

/** Janela para olhar falas da equipe: só as recentes contam como "assumiu". */
const JANELA_EQUIPE_ASSUMIU_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A equipe assumiu a conversa e a IA ainda não foi calada por isso? Devolve o
 * horário (criado_em) da fala da equipe que conta, ou null.
 *
 * Conta: a atendente respondendo o lead (classifyStaffMessage "takeover" ou
 * "sem_ia_recente") ou se apresentando para continuar o atendimento. Não conta:
 * resposta automática, aviso da plataforma, comunicado/disparo sem o lead ter
 * escrito (prospecção — o mesmo número manda recados da secretaria a todos os
 * pais). `tratadaAte`: falas até este horário já foram tratadas (a IA foi calada
 * por elas, ou a equipe devolveu a conversa tirando a etiqueta).
 */
export function equipeAssumiuConversa(
  msgs: HistoryMsg[],
  tratadaAte: string | null | undefined,
  agora: Date = new Date(),
): string | null {
  const corte = Math.max(
    tratadaAte ? Date.parse(tratadaAte) || 0 : 0,
    agora.getTime() - JANELA_EQUIPE_ASSUMIU_MS,
  );
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i]!;
    if (m.role !== "assistant" || m.meta?.origem !== "humano") continue;
    const at = m.criado_em ? Date.parse(m.criado_em) : NaN;
    if (Number.isNaN(at) || at <= corte) continue;
    const tipo = classifyStaffMessage(msgs, i);
    if (tipo === "takeover" || tipo === "sem_ia_recente") return m.criado_em!;
    if (tipo === "prospeccao" && APRESENTACAO_DA_ATENDENTE_RE.test(normalizar(m.content ?? ""))) {
      return m.criado_em!;
    }
  }
  return null;
}
