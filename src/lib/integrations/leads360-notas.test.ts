import { describe, expect, it } from "vitest";
import { notasDoAgendado } from "./leads360.server";

describe("notasDoAgendado", () => {
  it("data no formato que o Central360 lê e a loja junto", () => {
    expect(notasDoAgendado({ datetimeIso: "2026-12-12T15:00:00-03:00", loja: "Taquara Plaza" })).toBe(
      "Agendado para 12/12/2026 às 15:00 — Loja: Taquara Plaza",
    );
  });

  it("sem loja continua como antes", () => {
    expect(notasDoAgendado({ datetimeIso: "2026-12-12T15:00:00-03:00" })).toBe("Agendado para 12/12/2026 às 15:00");
    expect(notasDoAgendado({ loja: "  " })).toBe("Agendado pela IA");
  });

  it("observação extra vai no fim", () => {
    expect(notasDoAgendado({ datetimeIso: null, loja: "Araruama", extraNotes: "remarcado" })).toBe(
      "Agendado pela IA — Loja: Araruama — remarcado",
    );
  });
});
