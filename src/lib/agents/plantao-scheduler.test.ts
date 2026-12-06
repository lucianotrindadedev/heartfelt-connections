import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ listar: vi.fn(), criar: vi.fn(), llm: vi.fn() }));
vi.mock("@/lib/tools/clinicorp.server", async (orig) => ({
  ...(await orig<typeof import("@/lib/tools/clinicorp.server")>()),
  listClinicorpSlots: m.listar,
  createClinicorpAppointment: m.criar,
}));
vi.mock("./llm.server", async (orig) => ({
  ...(await orig<typeof import("./llm.server")>()),
  callLlmStructuredWithFallback: m.llm,
}));

import type { AgentContext } from "./context";
import { execCriarAgendamento, execListarHorarios } from "./scheduler.server";

// Datas bem à frente: o teste não pode vencer com o calendário.
const D1 = "2099-12-10";
const D2 = "2099-12-11";
const slot = (d: string, h: string) => ({
  start: `${d}T${h}:00-03:00`, end: `${d}T${h}:00-03:00`, localDate: d, fromTime: h, toTime: h, dentistPersonId: 1,
});
const of = (d: string, h: string) => ({ iso: `${d}T${h}:00-03:00`, date_label: d, time_label: h });

function ctx(over: Partial<AgentContext> = {}): AgentContext {
  return {
    accountId: "a", agentId: "g", conversationId: "c", stage: "SLOT_OFFER", leadData: {},
    conversationPhone: "21999990000", effectivePhone: "21999990000", channel: "whatsapp", helenaContact: null,
    agentSettings: { plantao_json: JSON.stringify({ nome: "Plantão de Implantes", datas: [D1, D2] }) },
    basePrompt: "", model: "x", qualifierModel: "x", qualifierFallbackModels: [], toolModel: "x", toolFallbackModels: [],
    fallbackModels: [], ragGateModel: "x", maxTokens: 10, temperature: 0, modelTemperatures: {}, orKey: "",
    integrations: { clinicorp: true, clinup: false, googleCalendar: false, clinicExperts: false, escalation: false, googleSheets: false },
    googleSheets: [], googleAgendas: [], clinicExpertsProfessionals: [], clinicExpertsUnidades: [], clinupProfessionals: [],
    history: [{ role: "user", content: "Quero saber do plantão de implantes" }],
    ...over,
  } as AgentContext;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.listar.mockResolvedValue({
    slots: [slot("2099-12-08", "16:00"), slot(D2, "11:30"), slot(D2, "15:00"), slot("2099-12-12", "08:00")],
    failedDates: [], busyCheckFailed: false,
  });
  m.llm.mockResolvedValue({ result: { eh_nome: true, motivo: "", confirma: true, ok: true }, response: {} });
});

describe("lead do plantão na agenda", () => {
  it("só recebe as datas do plantão, mesmo quando a busca pede outro dia", async () => {
    const r = await execListarHorarios(ctx(), undefined, undefined, "2099-12-08");
    expect(r.patch?.offered_slots?.map((s) => s.iso.slice(0, 16))).toEqual([`${D2}T11:30`, `${D2}T15:00`]);
    expect(r.result).toContain("10/12 e 11/12");
  });

  it("sem vaga: manda para a equipe em vez de oferecer outro dia", async () => {
    m.listar.mockResolvedValue({ slots: [slot("2099-12-12", "08:00")], failedDates: [], busyCheckFailed: false });
    const r = await execListarHorarios(ctx());
    expect(r.patch?.offered_slots).toEqual([]);
    expect(r.result).toContain("ESCALATED");
  });

  it("agenda fora do ar não vira 'esgotado'", async () => {
    m.listar.mockResolvedValue({ slots: [], failedDates: [D1], busyCheckFailed: false });
    expect((await execListarHorarios(ctx())).result).toContain("NÃO pôde ser consultada");
  });

  it("não cria horário fora do plantão", async () => {
    const o = of("2099-12-08", "16:00");
    const r = await execCriarAgendamento(ctx({ leadData: { name: "Ana Souza", selected_slot_iso: o.iso, offered_slots: [o] } as never }));
    expect(r.result).toContain("fora_do_plantao");
    expect(m.criar).not.toHaveBeenCalled();
  });

  it("outros leads continuam vendo a agenda inteira", async () => {
    const r = await execListarHorarios(ctx({ history: [{ role: "user", content: "quero clareamento" }] }), undefined, undefined, "2099-12-08");
    expect(r.patch?.offered_slots?.some((s) => s.iso.startsWith("2099-12-08"))).toBe(true);
  });
});

describe("simulação (dryRun)", () => {
  it("chega ao fim do agendamento sem criar nada na agenda", async () => {
    const o = of(D2, "15:00");
    const leadData = { name: "Ana Souza", selected_slot_iso: o.iso, offered_slots: [o] } as never;
    const r = await execCriarAgendamento(ctx({ dryRun: true, leadData }));
    expect(JSON.parse(r.result)).toMatchObject({ ok: true, simulado: true });
    expect(m.criar).not.toHaveBeenCalled();
  });
});
