// Plantão: campanha com DATAS FIXAS. Lead do plantão só recebe e só agenda
// horário nessas datas.
//
// Caso real (Dental Clinic Corcovado, dez/2026): o anúncio chamava para o
// "Plantão de Implantes" de 10 e 11/12, o prompt não falava do plantão e mandava
// ofertar "o primeiro dia disponível". A IA só sabia das datas pelo texto do
// anúncio, então metade dos leads recebeu outro dia e 5 de 14 agendamentos
// caíram fora. Escrever a regra no prompt não bastou: com a lista da agenda
// trazendo todos os dias, o modelo ainda disse "para o plantão tenho terça,
// 08/12". Por isso a restrição fica na busca de horários e na criação.
//
// Configuração: agents.settings.plantao_json =
//   {"nome":"Plantão de Implantes","datas":["2026-12-10","2026-12-11"],
//    "gatilhos":["condições especiais do plantão"],"exceto":["lente","canal"]}
// Desliga sozinho depois da última data. Só vale para agenda Clinicorp.
//
// PURO: sem I/O.

export const PLANTAO_SETTING = "plantao_json";

export interface Plantao {
  nome: string;
  /** YYYY-MM-DD, em ordem. */
  datas: string[];
  /** Frases que identificam o lead do plantão (o nome sempre vale). */
  gatilhos: string[];
  /** Assuntos que tiram do plantão quem só veio pelo anúncio e quer outra coisa. */
  exceto: string[];
}

function norm(s: unknown): string {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const textos = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => String(x ?? "").trim()).filter(Boolean) : [];

export function parsePlantao(raw: string | null | undefined): Plantao | null {
  if (!raw?.trim()) return null;
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    const nome = String(o?.nome ?? "").trim();
    const datas = textos(o?.datas)
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort();
    if (!nome || datas.length === 0) return null;
    return { nome, datas, gatilhos: textos(o.gatilhos), exceto: textos(o.exceto) };
  } catch {
    return null;
  }
}

/** Data YYYY-MM-DD no fuso de São Paulo. */
export function diaBrt(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(d);
}

/** O lead falou do tratamento do plantão (não só chegou pelo anúncio)? */
const TEMA_DE_IMPLANTE = /plant|protese|protocolo|dentadura|falta de dente|perdi/;

/**
 * Plantão que vale para ESTE lead agora, com só as datas que ainda não passaram.
 * null: sem plantão configurado, já passou, ou o lead não é do plantão.
 *
 * "Plantão" sozinho não identifica: "tô de plantão", "saindo do plantão" é o
 * trabalho do lead. Vale o NOME da campanha ou um gatilho, no texto do anúncio
 * ou na fala dele.
 */
export function plantaoDoLead(p: {
  settings: Record<string, unknown> | null | undefined;
  history: { role: string; content: string }[];
  anuncio?: string | null;
  agora?: Date;
}): Plantao | null {
  const plantao = parsePlantao(p.settings?.[PLANTAO_SETTING] as string | undefined);
  if (!plantao) return null;
  const hoje = diaBrt(p.agora ?? new Date());
  const datas = plantao.datas.filter((d) => d >= hoje);
  if (datas.length === 0) return null;

  const frases = [plantao.nome, ...plantao.gatilhos].map(norm).filter(Boolean);
  const cita = (t: string) => frases.some((f) => t.includes(f));
  const falas = norm(
    p.history
      .filter((m) => m.role === "user")
      .map((m) => m.content)
      .join(" \n "),
  );
  if (cita(falas)) return { ...plantao, datas };
  if (!cita(norm(p.anuncio))) return null;
  const querOutraCoisa =
    plantao.exceto.map(norm).some((x) => x && ` ${falas} `.includes(` ${x}`)) &&
    !TEMA_DE_IMPLANTE.test(falas);
  return querOutraCoisa ? null : { ...plantao, datas };
}

/** O horário (ISO) cai numa data do plantão? */
export function dentroDoPlantao(plantao: Plantao, iso: string | null | undefined): boolean {
  const t = iso ? Date.parse(iso) : NaN;
  return !Number.isNaN(t) && plantao.datas.includes(diaBrt(new Date(t)));
}

/** "10/12 e 11/12". */
export function datasDoPlantaoPorExtenso(plantao: Plantao): string {
  const l = plantao.datas.map((d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`);
  return l.length > 1 ? `${l.slice(0, -1).join(", ")} e ${l.at(-1)}` : l[0]!;
}

/**
 * Vagas do plantão na ordem de preferência do lead. Cada preferência (dia, turno)
 * só filtra se sobrar vaga: pedir terça ou um turno lotado não esvazia a oferta,
 * mas volta em `avisos` para a IA ser honesta.
 */
export function vagasDoPlantao<T extends { start: string; localDate: string }>(
  plantao: Plantao,
  slots: readonly T[],
  pref: { dia?: string | null; noTurno?: ((s: T) => boolean) | null },
  agora: Date = new Date(),
): { slots: T[]; avisos: string[] } {
  const avisos: string[] = [];
  let out = slots.filter(
    (s) => plantao.datas.includes(s.localDate) && Date.parse(s.start) > agora.getTime(),
  );
  if (out.length === 0) return { slots: [], avisos };
  if (pref.dia) {
    const noDia = out.filter((s) => s.localDate === pref.dia);
    if (noDia.length > 0) out = noDia;
    else
      avisos.push(
        plantao.datas.includes(pref.dia)
          ? `O dia ${pref.dia} do plantão está sem vaga. Os horários abaixo são do outro dia do plantão.`
          : `O lead citou ${pref.dia}, que NÃO é dia do plantão. Diga que as condições especiais valem só em ${datasDoPlantaoPorExtenso(plantao)} e ofereça os horários abaixo.`,
      );
  }
  if (pref.noTurno) {
    const noTurno = out.filter(pref.noTurno);
    if (noTurno.length > 0) out = noTurno;
    else avisos.push("Sem vaga no turno pedido no plantão. Os horários abaixo são de outro turno: diga isso.");
  }
  return { slots: out, avisos };
}

/** Regra que acompanha todo retorno da agenda para lead do plantão. */
export function regraDoPlantao(plantao: Plantao): string {
  return `Este lead é do ${plantao.nome}: ofereça e agende SOMENTE em ${datasDoPlantaoPorExtenso(plantao)}. Nunca chame outra data de plantão nem ofereça outro dia. Se ele disser que não pode em nenhuma dessas datas, não ofereça outra: avise que a equipe continua o atendimento por aqui e use next_stage="ESCALATED", com o motivo em escalation_reason.`;
}

/** Retorno da agenda quando não sobrou vaga no plantão. */
export function semVagaNoPlantao(plantao: Plantao): string {
  return `As vagas do ${plantao.nome} (${datasDoPlantaoPorExtenso(plantao)}) acabaram. NÃO ofereça outra data. Diga que as vagas do plantão estão esgotadas e que a equipe continua o atendimento por aqui, e use next_stage="ESCALATED" com escalation_reason="Lead do ${plantao.nome}: sem vaga nas datas do plantão".`;
}

/** Tira da conversa horários fora do plantão ofertados antes da trava. */
export function semHorariosForaDoPlantao<
  L extends {
    offered_slots?: { iso: string }[];
    selected_slot_iso?: string;
    appointment_id?: unknown;
    remarcar_de_id?: string;
  },
>(plantao: Plantao, ld: L): { leadData: L; mudou: boolean } {
  // Já agendado (ou trocando de horário): não mexe no que está marcado.
  if (ld.appointment_id || (ld.remarcar_de_id ?? "").trim()) return { leadData: ld, mudou: false };
  const ofertados = ld.offered_slots ?? [];
  const validos = ofertados.filter((s) => dentroDoPlantao(plantao, s.iso));
  const escolhaFora = !!ld.selected_slot_iso && !dentroDoPlantao(plantao, ld.selected_slot_iso);
  if (validos.length === ofertados.length && !escolhaFora) return { leadData: ld, mudou: false };
  return {
    leadData: {
      ...ld,
      offered_slots: validos,
      ...(escolhaFora ? { selected_slot_iso: "" } : {}),
    },
    mudou: true,
  };
}
