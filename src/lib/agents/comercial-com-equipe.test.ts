import { describe, expect, it } from "vitest";
import type { HistoryMsg } from "./human-messages";
import {
  agendaTravadaAteValores,
  assuntosComerciais,
  deveForcarRepasseComercial,
  equipeAssumiuConversa,
  equipeJaApresentouValores,
  motivoRepasseComercial,
  repasseComercialPendente,
  respostaRepasseComercial,
} from "./comercial-com-equipe";

const T0 = Date.parse("2026-12-01T12:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const lead = (min: number, content: string): HistoryMsg => ({ role: "user", content, meta: {}, criado_em: at(min) });
const ia = (min: number, content: string): HistoryMsg => ({
  role: "assistant",
  content,
  meta: { origem: "agente" },
  criado_em: at(min),
});
const equipe = (min: number, content: string): HistoryMsg => ({
  role: "assistant",
  content,
  meta: { origem: "humano" },
  criado_em: at(min),
});
const LIGADO = { agenda_so_apos_valores: "true" };

describe("assuntosComerciais", () => {
  it("valores, bolsa, neurodivergência e visita", () => {
    expect(assuntosComerciais("Qual o valor da mensalidade do 4º ano?")).toEqual(["valores"]);
    expect(assuntosComerciais("Consegue me adiantar valores pra entender antes de agendar")).toEqual([
      "valores",
      "visita",
    ]);
    expect(assuntosComerciais("Vocês trabalham com bolsa? Vim pelo Quero Bolsa")).toEqual(["bolsa"]);
    expect(assuntosComerciais("Meu filho é autista, nível de suporte 2, tem laudo")).toEqual([
      "neurodivergencia",
    ]);
    expect(assuntosComerciais("meu filho é neurodivergente")).toEqual(["neurodivergencia"]);
    expect(assuntosComerciais("Gostaria de agendar uma visita para conhecer a escola")).toEqual(["visita"]);
  });

  it("'valores' de princípio e conversa comum não contam", () => {
    expect(assuntosComerciais("Para nós é importante valores e princípios")).toEqual([]);
    expect(assuntosComerciais("Educação e valores humanos")).toEqual([]);
    expect(assuntosComerciais("Outubro é um mês atípico por aqui")).toEqual([]);
    expect(assuntosComerciais("Ela vai para o 3º ano, estuda no colégio do bairro")).toEqual([]);
    expect(assuntosComerciais("Visita minha página, trabalho com fotografia")).toEqual([]);
  });
});

describe("agenda só depois dos valores", () => {
  it("fica fechada até a equipe mandar valor em reais", () => {
    const sem = [lead(0, "quero informações"), ia(1, "Qual é o nome do aluno?")];
    expect(agendaTravadaAteValores(LIGADO, sem)).toBe(true);
    const com = [...sem, equipe(30, "O investimento é a partir de R$ 2.398,00.")];
    expect(equipeJaApresentouValores(com)).toBe(true);
    expect(agendaTravadaAteValores(LIGADO, com)).toBe(false);
  });

  it("R$ dito pela IA não abre a agenda; opção desligada nunca trava", () => {
    const msgs = [lead(0, "quanto custa?"), ia(1, "Fica R$ 100")];
    expect(agendaTravadaAteValores(LIGADO, msgs)).toBe(true);
    expect(agendaTravadaAteValores({}, msgs)).toBe(false);
  });

  it("eco da nossa resposta não conta como valor da equipe", () => {
    const msgs = [lead(0, "oi"), ia(1, "O valor é R$ 2.000,00"), equipe(1, "O valor é R$ 2.000,00")];
    expect(equipeJaApresentouValores(msgs)).toBe(false);
  });
});

describe("repasse comercial", () => {
  it("força depois de 2 respostas da IA ao assunto", () => {
    const um = [lead(0, "Qual o valor?"), ia(1, "Qual período vocês pensam?")];
    expect(deveForcarRepasseComercial(repasseComercialPendente(um))).toBe(false);
    const dois = [...um, lead(2, "Integral"), ia(3, "E qual a escola atual?"), lead(4, "Escola X")];
    const p = repasseComercialPendente(dois)!;
    expect(p.assuntos).toEqual(["valores"]);
    expect(p.respostasDaIaDesde).toBe(2);
    expect(deveForcarRepasseComercial(p)).toBe(true);
    expect(respostaRepasseComercial(p)).toContain("valores e as condições");
    expect(motivoRepasseComercial(p, "")).toContain('O lead escreveu: "Qual o valor?"');
  });

  it("assunto respondido pela equipe não reabre a passagem", () => {
    const msgs = [
      lead(0, "Qual o valor?"),
      ia(1, "Já te passo para a equipe"),
      equipe(60, "Oi! Sou a Ana e darei continuidade"),
      lead(61, "ok"),
      ia(62, "Como posso ajudar?"),
      lead(63, "obrigada"),
      ia(64, "Imagina!"),
    ];
    expect(repasseComercialPendente(msgs)).toBeNull();
  });

  it("sem assunto da equipe não há passagem", () => {
    const msgs = [lead(0, "Oi"), ia(1, "Olá!"), lead(2, "3º ano"), ia(3, "Que bom"), lead(4, "ok"), ia(5, "?")];
    expect(repasseComercialPendente(msgs)).toBeNull();
  });

  it("neurodivergência: passa para a equipe sem citar valores na resposta", () => {
    const msgs = [lead(0, "Ele é autista"), ia(1, "Qual o nível de suporte?"), lead(2, "2"), ia(3, "Tem laudo?")];
    const p = repasseComercialPendente(msgs)!;
    expect(p.assuntos).toEqual(["neurodivergencia"]);
    expect(respostaRepasseComercial(p)).not.toContain("valores");
  });
});

describe("equipe assumiu a conversa", () => {
  const agora = new Date(T0 + 90 * 60_000);

  it("atendente respondendo o lead numa conversa da IA → assumiu", () => {
    const msgs = [
      lead(0, "Quero saber valores"),
      ia(1, "Qual período?"),
      lead(5, "Integral"),
      equipe(20, "Olá Fulana, boa tarde! Tudo bem? Sou a Ana e darei continuidade ao seu atendimento."),
      lead(25, "Oi"),
    ];
    expect(equipeAssumiuConversa(msgs, null, agora)).toBe(at(20));
    // Já tratada (a IA foi calada por ela, ou a equipe devolveu a conversa).
    expect(equipeAssumiuConversa(msgs, at(20), agora)).toBeNull();
  });

  it("comunicado sem o lead ter escrito não é assumir", () => {
    const msgs = [
      lead(0, "Oi"),
      ia(1, "Como posso ajudar?"),
      equipe(400, "Srs. Pais e Responsáveis: na próxima terça teremos a vivência dos alunos."),
      lead(401, "Que legal"),
    ];
    expect(equipeAssumiuConversa(msgs, null, new Date(T0 + 402 * 60_000))).toBeNull();
  });

  it("atendente se apresentando sem o lead ter escrito → assumiu", () => {
    const msgs = [
      lead(0, "Qual o valor?"),
      ia(1, "Vou passar para a equipe"),
      equipe(600, "Bom dia! Estamos com a IA em teste, sou a Ana e darei continuidade ao seu atendimento."),
      lead(610, "Bom dia"),
    ];
    expect(equipeAssumiuConversa(msgs, null, new Date(T0 + 611 * 60_000))).toBe(at(600));
  });

  it("resposta automática instantânea não é assumir", () => {
    const msgs = [lead(0, "Oi"), equipe(0.1, "Olá! Em breve retornaremos."), lead(3, "ok")];
    expect(equipeAssumiuConversa(msgs, null, agora)).toBeNull();
  });
});
