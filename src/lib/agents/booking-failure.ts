// Classificação e tratamento de falhas do criar_agendamento.
//
// Contexto (caso real 07/07, Clinicorp "costalima", lead 21 99620-0364):
// a agenda ofertou 10:00 (disponível de verdade — validado no endpoint), a lead
// aceitou e criar_agendamento falhou. A "trava de confirmação falsa" do scheduler
// então dizia SEMPRE "esse horário acabou de ficar indisponível" e re-ofertava os
// `offered_slots` em cache — que ainda continham as 10:00 que acabaram de falhar.
// Resultado: mensagem mentirosa ("indisponível" quando a falha foi técnica) e
// auto-contraditória (re-ofertar o mesmo horário).
//
// Este módulo distingue os dois casos e nunca re-oferta o slot que falhou:
//  - "conflict"  → o horário está mesmo ocupado: poda o slot e reoferta OUTROS.
//  - "technical" → falha ao registrar (slot segue livre): não mente, tenta de novo
//    e, se persistir, escala para um humano concluir.

export type BookingFailureKind = "conflict" | "technical";

/** Textos que indicam INDISPONIBILIDADE real (slot tomado), não falha técnica. */
const CONFLICT_RE =
  /INDISPON|indispon|conflit|ocupad|tomad|reservad|j[áa]\s*agendad|not\s*available|unavailable|already\s*booked|slot\s*taken/i;

/** Classifica a mensagem de erro do booking em conflito (slot ocupado) x técnica. */
export function classifyBookingError(msg: string): BookingFailureKind {
  return CONFLICT_RE.test(msg) ? "conflict" : "technical";
}

/**
 * Erros de VALIDAÇÃO (não são falha de create nem conflito de horário): campos
 * obrigatórios pendentes, nome inválido, slot/nome/telefone ausente. O agente
 * trata pedindo o dado — não devem virar "indisponível" nem "problema técnico".
 */
const VALIDATION_MARKERS =
  /"missing"\s*:|"need_valid_name"|"need_full_name"|NOME_INVALIDO|NOME_INCOMPLETO|Campos obrigatórios|selected_slot_iso ausente|name ausente|telefone ausente/i;

/**
 * `error_kind` emitidos pelos GUARDS do scheduler: o agendamento foi segurado de
 * PROPÓSITO (slot fora da oferta real, data divergente da afirmada ao lead,
 * intenção não confirmada). Não são falha de create — o horário nunca chegou a
 * ser tentado e nada está quebrado.
 *
 * Casos reais 15-16/07 (Gustavo 21 99969-7832 / Sorriamed e Klaiby 61 98176-3084
 * / MF Beauty): o guard de intenção segurou corretamente ("Posso confirmar
 * amanhã?" e "Segunda" contra um slot de sexta), mas como esses kinds não eram
 * reconhecidos aqui, a classificação caía na inferência por texto e virava
 * "technical" → o lead recebia "tive um probleminha técnico" (mentira: não havia
 * problema técnico) e, no 2º turn, a conversa escalava para humano com
 * escalation_reason="falha_tecnica_agendamento". A resposta certa é deixar o LLM
 * responder ao que o lead pediu, que é o que a própria mensagem do guard instrui.
 */
const GUARD_HOLD_KINDS = new Set([
  "slot_not_offered",
  "date_mismatch",
  "intent_hold",
  "fora_do_plantao",
]);

/**
 * true quando `result` é um HOLD deliberado de guard (ver GUARD_HOLD_KINDS) — não
 * é conflito de horário nem falha técnica de create.
 */
export function isGuardHoldFailure(result: string | undefined | null): boolean {
  if (!result) return false;
  const m = result.match(/"error_kind"\s*:\s*"([^"]+)"/);
  return m ? GUARD_HOLD_KINDS.has(m[1]) : false;
}

/**
 * Extrai a classificação de falha REAL de create de um `result` (JSON string) de
 * criar_agendamento. Retorna null quando não é falha (ok:true/ausente), quando é
 * apenas erro de validação (campo pendente etc.) ou quando é um hold de guard.
 * Só o `error_kind` explícito "conflict"/"technical" marca falha de create; um
 * kind desconhecido NUNCA vira falha técnica inventada (fail-safe: novos guards
 * entram sem produzir "probleminha técnico" falso). Sem `error_kind`, infere do
 * texto — exceto para erros de validação.
 */
export function parseBookingFailure(
  result: string | undefined | null,
): { kind: BookingFailureKind } | null {
  if (!result) return null;
  const kindMatch = result.match(/"error_kind"\s*:\s*"([^"]+)"/);
  if (kindMatch) {
    const kind = kindMatch[1];
    if (kind === "conflict" || kind === "technical") return { kind };
    return null;
  }
  if (!/"ok"\s*:\s*false/.test(result)) return null;
  if (VALIDATION_MARKERS.test(result)) return null;
  return { kind: classifyBookingError(result) };
}

/**
 * true quando `result` é uma falha de VALIDAÇÃO (campo obrigatório faltando,
 * nome inválido, slot/telefone ausente) — não é conflito de horário nem
 * falha técnica de create. Caso real (08/07, Maple Bear Osasco, lead Ana
 * Carolina): a trava de confirmação falsa não distinguia isso de uma falha
 * REAL e sobrescrevia a resposta do LLM com "esse horário acabou de ficar
 * indisponível" — mentira dupla, já que nem chegou a tentar o horário (o
 * agendamento nunca foi tentado de verdade; faltava um campo válido) e a
 * causa real (data de nascimento) nunca era comunicada ao lead, que ficava
 * em loop até precisar de um humano.
 */
export function isValidationOnlyFailure(result: string | undefined | null): boolean {
  if (!result) return false;
  return /"ok"\s*:\s*false/.test(result) && VALIDATION_MARKERS.test(result);
}

export interface OfferedSlotLike {
  iso: string;
  date_label: string;
  time_label: string;
}

/** Remove de `slots` o horário que falhou (`failedIso`). Nunca re-oferta o slot ruim. */
export function pruneOfferedSlot<T extends OfferedSlotLike>(
  slots: T[] | undefined,
  failedIso: string | undefined,
): T[] {
  const list = slots ?? [];
  if (!failedIso) return [...list];
  return list.filter((s) => s.iso !== failedIso);
}

/** Mensagem para CONFLITO real: reoferta até 2 horários REMANESCENTES (nunca o que falhou). */
export function buildConflictReply(remaining: OfferedSlotLike[]): string {
  const opcoes = remaining
    .slice(0, 2)
    .map((s) => `${s.date_label} às ${s.time_label}`)
    .join(" ou ");
  return opcoes
    ? `Ihh, esse horário acabou de ficar indisponível 😕 Mas consigo te encaixar em ${opcoes}. Qual fica melhor pra você?`
    : "Ihh, esse horário acabou de ficar indisponível 😕 Me dá só um instante que já te trago outras opções de horário, tá?";
}

/**
 * Mensagem de RE-OFERTA usada quando uma confirmação FALSA é barrada: lista até
 * 2 horários REAIS já ofertados e pede pro lead escolher. Diferente de
 * buildConflictReply, NÃO diz "indisponível" — aqui o horário afirmado pelo LLM
 * nunca foi uma opção real (foi alucinado), não um slot que ficou ocupado.
 */
export function buildReofferReply(remaining: OfferedSlotLike[]): string {
  const opcoes = remaining
    .slice(0, 2)
    .map((s) => `${s.date_label} às ${s.time_label}`)
    .join(" ou ");
  return opcoes
    ? `Pra fechar certinho: os horários que consigo são ${opcoes}. Qual deles fica melhor pra você? 😊`
    : "Deixa eu confirmar a agenda pra te passar os horários certinhos — só um instante. 😊";
}

/**
 * O horário escolhido (`chosenIso`) é um slot REAL, que está entre os ofertados?
 *
 * Usado pela trava de confirmação falsa para distinguir dois casos que exigem
 * tratamentos OPOSTOS quando o turn termina sem appointment_id:
 *  - slot REAL (lead escolheu de verdade) → a escolha é legítima, faltou só
 *    concluir (ex.: campo obrigatório pendente). NÃO pode apagar a escolha nem
 *    re-ofertar: apagar derruba o stage de NAME_COLLECT pra SLOT_OFFER
 *    (name_collect_requires_slot) e a conversa entra em loop infinito de
 *    re-oferta. Casos reais (Costa Lima Recreio, 18–19/07): 21 98542-7519
 *    ("Quarta 15:15") e 21 97351-5530 ("16") ficaram presas repetindo a mesma
 *    re-oferta sem nunca agendar.
 *  - slot ALUCINADO (não está na lista ofertada) → aí sim re-oferta os reais e
 *    limpa a escolha.
 */
export function findChosenRealSlot<T extends OfferedSlotLike>(
  offered: T[] | undefined,
  chosenIso: string | undefined | null,
): T | undefined {
  const iso = (chosenIso ?? "").trim();
  if (!iso) return undefined;
  return (offered ?? []).find((s) => s.iso === iso);
}

/**
 * Detecta uma AFIRMAÇÃO de que o agendamento foi CONCLUÍDO/confirmado (não uma
 * oferta nem pergunta). Rede de segurança: se um turn do scheduler termina SEM
 * appointment_id mas a resposta afirma que agendou, o texto é substituído — o
 * lead nunca recebe confirmação de uma consulta que não existe.
 *
 * Conservador de propósito: casa formas AFIRMATIVAS de conclusão
 * ("ficou agendada", "agendamento concluído com sucesso", "agendada para
 * segunda"), NÃO ofertas/perguntas ("posso agendar?", "quer que eu marque?",
 * "vou confirmar sua reserva"). Só é consultado quando appointment_id está
 * ausente, então uma confirmação LEGÍTIMA (com appointment_id) nunca é afetada.
 *
 * Caso real (18/07, Costa Lima Recreio, Haiku a 0.7): lead disse "segunda feira"
 * (dia nunca ofertado); o modelo inventou o slot e respondeu "agendamento
 * concluído com sucesso" sem nada ter sido criado.
 */
export function claimsBookingConfirmed(reply: string | undefined | null): boolean {
  const t = (reply ?? "").toLowerCase();
  if (!t) return false;

  // Referência a dia/hora na resposta. Usada pelas duas formas que NÃO contêm a
  // palavra "agendado" (compromisso marcado + despedida de confirmação): sem
  // dia/hora não há promessa de vaga nenhuma.
  const temHorario =
    /\b(?:[àa]s\s*)?\d{1,2}\s*(?::\s*[0-5]\d|h(?:s|rs?|oras?)?\b)/.test(t) ||
    /\b(segunda|ter[cç]a|quarta|quinta|sexta|s[áa]bado|domingo|amanh[ãa]|hoje)\b/.test(t);

  if (
    /\bagendamento\b[^.!?\n]{0,40}\b(conclu[ií]d[oa]|realizad[oa]|efetuad[oa]|feito|registrad[oa]|confirmad[oa])\b/.test(t) ||
    /\b(ficou|est[áa]|foi|est[aã]o)\s+(agendad[oa]|marcad[oa]|confirmad[oa]|reservad[oa])\b/.test(t) ||
    /\bagendad[oa]\s+(com\s+sucesso|para\b)/.test(t) ||
    /\breservad[oa]\s+(com\s+sucesso|para\b)/.test(t)
  ) {
    return true;
  }

  // COMPROMISSO MARCADO SEM A PALAVRA "AGENDADO" — "Sua avaliação na MF Beauty
  // ficou PARA quinta-feira, 20/08 às 14:30". Para o lead isso é uma
  // confirmação fechada, mas nenhuma das formas acima casa: o particípio
  // ("agendada"/"marcada") nunca aparece, só o verbo + "para" + o dia.
  // Casos reais (Central de atendimento MF Beauty, 15-16/08): Rafaela Adriano
  // (21 97996-8794) e Anete Lessa Leal (21 97197-1008) receberam exatamente
  // essa frase com tools=[] — nada foi criado na agenda, nenhuma trava disparou
  // e as duas apareceram na clínica em horários que não existiam.
  //
  // Exige o SUBSTANTIVO do compromisso + verbo no passado/presente + "para".
  // "Sua avaliação PODE FICAR para quinta?" (oferta) não casa: o verbo teria de
  // ser "ficar", que está fora da lista. "seria para" idem.
  const compromissoMarcado =
    /\b(sua|seu|a\s+sua|o\s+seu)\s+(avalia[çc][ãa]o|consulta|visita|hor[áa]rio|agendamento|atendimento|sess[ãa]o|procedimento)\b[^.!?\n]{0,60}\b(ficou|fica|ficar[áa]|est[áa]|ser[áa]|foi)\s+(para|pra|em|no|na)\b/;
  // Primeira pessoa no PASSADO: "já marquei pra você quinta às 14:30". O
  // infinitivo ("posso marcar", "vou agendar") não casa — só o pretérito.
  const marqueiPraVoce = /\b(j[áa]\s+)?(agendei|marquei|reservei)\b/;
  if ((compromissoMarcado.test(t) || marqueiPraVoce.test(t)) && temHorario) {
    return true;
  }

  // DESPEDIDA DE CONFIRMAÇÃO — o agente não usa a palavra "agendado", mas
  // encerra como se a vaga existisse: "Vamos ficar aguardando você na
  // sexta-feira, 14/08 às 08:00", "te esperamos quinta às 10h", "nos vemos
  // amanhã às 9h". Para o lead isso é uma confirmação; sem appointment_id ele
  // aparece na clínica num horário que não existe.
  // Caso real (Implanto Master Venda Nova, Jose Francisco 31 99757-0449,
  // 11/08): o lead escreveu "Confirmado", o agente respondeu "Obrigada por
  // confirmar 😊 ... Vamos ficar aguardando você na sexta-feira, 14/08 às
  // 08:00" com tools=[] — nada foi criado na agenda e nenhuma trava disparou.
  //
  // Exige a REFERÊNCIA A HORÁRIO na mesma frase: "vamos aguardar sua
  // confirmação"/"fico no aguardo" (sem dia/hora) não são confirmação e
  // continuam passando.
  //
  // O ramo do pronome ANTES do verbo ("te esperamos") cobria só as formas
  // conjugadas e deixava passar o GERÚNDIO e o INFINITIVO — "Estaremos te
  // esperando 💎" era o fecho padrão da Central MF Beauty e nunca disparou a
  // trava (Rafaela 21 97996-8794 e Anete 21 97197-1008, 15-16/08).
  const despedida =
    /\b(aguardando|aguardamos|esperando|esperamos|espero)\s+(voc[êe]|vc|o\s+senhor|a\s+senhora|te\b)|\bte\s+(esperamos|aguardamos|espero|aguardo|esperando|aguardando|esperar|aguardar)\b|\bnos\s+vemos\b/;
  if (despedida.test(t) && temHorario) return true;

  // PARABÉNS DE FECHAMENTO — o roteiro pós-agendamento ("Parabéns por dar esse
  // primeiro passo rumo à melhor versão do seu sorriso") sem dia, hora nem a
  // palavra "agendado". Para o lead é o fim do agendamento. Caso real (Sorriso
  // Saúde, Cleusa 27 98813-0617, 22/11): o nome não foi gravado, nada foi
  // criado na agenda e ela recebeu o vídeo de como chegar + esse parabéns.
  // Sem dia/hora de propósito: o parabéns É a confirmação. Só é consultado
  // sem appointment_id, então o parabéns legítimo (agendou) nunca é afetado.
  // Resposta com pergunta ("Parabéns pela decisão! Vamos marcar sua
  // avaliação?") é condução, não fechamento — não conta.
  if (t.includes("?")) return false;
  return /\bparab[ée]ns\b[^.!?\n]{0,60}\b(primeiro\s+passo|agendamento|agendad[oa]|marcad[oa]|consulta|avalia[çc][ãa]o|visita)\b/.test(
    t,
  );
}

/** Falha TÉCNICA (slot segue livre): não mente, avisa que vai tentar de novo. */
export const TECH_RETRY_REPLY =
  "Puxa, tive um probleminha técnico aqui pra registrar sua reserva agora. 😕 Me dá só um instantinho que já vou tentar de novo e te confirmo, tá?";

/**
 * A resposta é o aviso determinístico de retry técnico?
 *
 * TECH_RETRY_REPLY contém "só um instantinho", que é exatamente o padrão que a
 * trava anti-enrolação (looksLikeStallReply) caça. Resultado real (Odonto
 * Sorrisos, Rosa Maria 87 99996-1903, 19/09): o create falhou, o scheduler
 * gerou o aviso honesto — e o orquestrador o classificou como enrolação e
 * trocou por "Quase lá! Só me confirma que posso garantir esse horário".
 * A lead respondeu "Sim" achando que faltava confirmação dela; a 2ª tentativa
 * falhou igual e a conversa escalou. O aviso ficou só no meta
 * (reply_llm_original), nunca chegou à lead.
 *
 * Este texto não é promessa vazia do modelo: é fala fixa do nosso código e a
 * nova tentativa acontece de fato no turno seguinte. Fica isento da trava.
 */
export function isTechRetryReply(reply: string): boolean {
  return reply.includes(TECH_RETRY_REPLY);
}

/** Falha TÉCNICA persistente: escala para um humano concluir (não fica em loop). */
export const TECH_ESCALATE_REPLY =
  "Puxa, tive uma dificuldade técnica aqui pra concluir sua reserva. 😕 Já vou pedir pra uma pessoa do nosso time finalizar seu agendamento e te confirmar rapidinho, tá bom?";

/** Motivo de escalada registrado em lead_data.escalation_reason. */
export const TECH_ESCALATION_REASON = "falha_tecnica_agendamento";

/** Após esta quantidade de falhas técnicas consecutivas, escala para humano. */
export const MAX_BOOKING_TECH_RETRIES = 2;

/**
 * O lead tem um agendamento VIGENTE? Criado neste turno (no patch) sempre
 * conta. O do lead_data só conta se o horário ainda não passou (3h de folga):
 * quem volta depois da consulta continua com o appointment_id antigo, e as
 * travas que só rodam "sem agendamento" ficavam desligadas para ele.
 * Sem booked_slot_iso (agendamento antigo sem data gravada) segue contando —
 * sem a data não dá para saber se passou.
 */
export function agendamentoVigente(
  leadData: { appointment_id?: unknown; booked_slot_iso?: string | null },
  patch?: { appointment_id?: unknown; booked_slot_iso?: string | null } | null,
  agora: Date = new Date(),
): boolean {
  if (patch?.appointment_id) return true;
  if (!leadData.appointment_id) return false;
  const quando = Date.parse((patch?.booked_slot_iso ?? leadData.booked_slot_iso ?? "").trim());
  if (Number.isNaN(quando)) return true;
  return quando >= agora.getTime() - 3 * 3600_000;
}
