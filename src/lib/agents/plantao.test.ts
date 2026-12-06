import { describe, expect, it } from "vitest";
import { isGuardHoldFailure, parseBookingFailure } from "./booking-failure";
import {
  datasDoPlantaoPorExtenso,
  dentroDoPlantao,
  parsePlantao,
  plantaoDoLead,
  semHorariosForaDoPlantao,
  vagasDoPlantao,
} from "./plantao";

const settings = {
  plantao_json: JSON.stringify({
    nome: "Plantão de Implantes",
    datas: ["2026-12-11", "2026-12-10"],
    gatilhos: ["condições especiais do plantão"],
    exceto: ["lente", "canal"],
  }),
};
const P = parsePlantao(settings.plantao_json)!;
const ANUNCIO = "Nos dias 10 e 11 de dezembro, a clínica realiza o Plantão de Implantes.";
const agora = new Date("2026-12-06T15:00:00-03:00");
const u = (...c: string[]) => c.map((content) => ({ role: "user", content }));
const slot = (d: string, h: string) => ({ start: `${d}T${h}:00-03:00`, localDate: d, fromTime: h });

describe("plantaoDoLead", () => {
  it("vale pela fala do lead ou pelo anúncio, mesmo com 1ª mensagem genérica", () => {
    expect(plantaoDoLead({ settings, agora, history: u("Quero aproveitar as condições especiais do plantão") })).toBeTruthy();
    expect(plantaoDoLead({ settings, agora, history: u("Olá! Posso ter mais informações?"), anuncio: ANUNCIO })).toBeTruthy();
    expect(plantaoDoLead({ settings, agora, history: u("Olá! Posso ter mais informações?") })).toBeNull();
  });

  it("plantão do TRABALHO do lead não conta", () => {
    expect(plantaoDoLead({ settings, agora, history: u("Hoje não dá, tô de plantão", "vou estar saindo de plantão") })).toBeNull();
  });

  it("veio pelo anúncio mas quer outro tratamento: fluxo normal", () => {
    expect(plantaoDoLead({ settings, agora, anuncio: ANUNCIO, history: u("Quero fazer lentes") })).toBeNull();
    expect(plantaoDoLead({ settings, agora, anuncio: ANUNCIO, history: u("lente e também uso dentadura") })).toBeTruthy();
  });

  it("desliga sozinho: no 2º dia sobra só ele, depois acaba", () => {
    const h = u("plantão de implantes");
    expect(plantaoDoLead({ settings, history: h, agora: new Date("2026-12-11T08:00:00-03:00") })?.datas).toEqual(["2026-12-11"]);
    expect(plantaoDoLead({ settings, history: h, agora: new Date("2026-12-11T23:30:00-03:00") })).toBeTruthy();
    expect(plantaoDoLead({ settings, history: h, agora: new Date("2026-12-12T00:10:00-03:00") })).toBeNull();
  });

  it("configuração ausente ou quebrada não restringe ninguém", () => {
    for (const raw of ["", "{", '{"nome":"X"}', '{"nome":"X","datas":["10/12"]}']) expect(parsePlantao(raw)).toBeNull();
    expect(plantaoDoLead({ settings: {}, history: u("plantão de implantes"), agora })).toBeNull();
  });
});

describe("vagasDoPlantao", () => {
  const slots = [slot("2026-12-08", "16:00"), slot("2026-12-11", "11:30"), slot("2026-12-11", "15:00"), slot("2026-12-12", "08:00")];

  it("só devolve as datas do plantão, mesmo pedindo terça", () => {
    const r = vagasDoPlantao(P, slots, { dia: "2026-12-08" }, agora);
    expect(r.slots.map((s) => s.start.slice(0, 16))).toEqual(["2026-12-11T11:30", "2026-12-11T15:00"]);
    expect(r.avisos[0]).toContain("NÃO é dia do plantão");
  });

  it("dia do plantão lotado: oferece o outro e avisa", () => {
    const r = vagasDoPlantao(P, slots, { dia: "2026-12-10" }, agora);
    expect(r.slots).toHaveLength(2);
    expect(r.avisos[0]).toContain("sem vaga");
  });

  it("turno filtra quando há vaga; hora que já passou sai", () => {
    expect(vagasDoPlantao(P, slots, { noTurno: (s) => s.fromTime >= "12:00" }, agora).slots).toHaveLength(1);
    expect(vagasDoPlantao(P, slots, {}, new Date("2026-12-11T12:00:00-03:00")).slots).toHaveLength(1);
    expect(vagasDoPlantao(P, [slot("2026-12-12", "08:00")], {}, agora).slots).toEqual([]);
  });
});

describe("horários fora do plantão", () => {
  it("saem da oferta e da escolha; quem já agendou não é mexido", () => {
    const ld = { offered_slots: [{ iso: "2026-12-08T13:00:00-03:00" }, { iso: "2026-12-11T15:00:00-03:00" }], selected_slot_iso: "2026-12-08T13:00:00-03:00" };
    const r = semHorariosForaDoPlantao(P, ld);
    expect(r.mudou).toBe(true);
    expect(r.leadData.offered_slots).toEqual([{ iso: "2026-12-11T15:00:00-03:00" }]);
    expect(r.leadData.selected_slot_iso).toBe("");
    expect(semHorariosForaDoPlantao(P, { ...ld, appointment_id: "1" }).mudou).toBe(false);
  });

  it("dia é contado no fuso de São Paulo", () => {
    expect(dentroDoPlantao(P, "2026-12-12T01:00:00Z")).toBe(true);
    expect(dentroDoPlantao(P, "2026-12-12T11:00:00-03:00")).toBe(false);
    expect(datasDoPlantaoPorExtenso(P)).toBe("10/12 e 11/12");
  });

  it("bloqueio na criação não vira falha técnica para o lead", () => {
    const r = JSON.stringify({ ok: false, error_kind: "fora_do_plantao", error: "x" });
    expect(isGuardHoldFailure(r)).toBe(true);
    expect(parseBookingFailure(r)).toBeNull();
  });
});
