// Contexto que cada sub-agente recebe ao rodar. É um snapshot read-only
// montado pelo orchestrator. Sub-agentes nunca alteram o contexto diretamente
// — eles propõem mudanças via AgentResult.lead_data_patch / next_stage.

import type { ConversationChannel } from "@/lib/conversation-channel.server";
import type { HelenaContact } from "@/lib/helena.server";
import type { LeadData, Stage } from "./stage";

export interface AgentContext {
  /** IDs. */
  accountId: string;
  agentId: string;
  conversationId: string;
  sessionId?: string;

  /** Estado atual. */
  stage: Stage;
  leadData: LeadData;

  /** Identidade do lead. */
  conversationPhone: string;
  effectivePhone: string | null;
  channel: ConversationChannel;
  helenaContact: HelenaContact | null;

  /** Configuração textual da conta (preenchida pelo template). */
  agentSettings: Record<string, string>;
  /** Prompt customizado do usuário (system_prompt da tabela agents). */
  basePrompt: string;

  /** LLM. */
  model: string;
  /** Modelo do qualifier (responde RECEPTION/QUALIFICATION + decisoes de
   *  roteamento e tools de tag/midia). Por padrão = default_model configurado
   *  na conta; pode ser sobrescrito por account_llm_config.qualifier_model. */
  qualifierModel: string;
  /** Fallback do qualifier quando o modelo principal falha. Por padrão =
   *  fallback_models configurado na conta. */
  qualifierFallbackModels: string[];
  /** Modelo para tool calling no scheduler (separado do model de conversa/JSON). */
  toolModel: string;
  /** Fallback do tool loop do scheduler. */
  toolFallbackModels: string[];
  /** Cadeia de fallback: tentada em ordem se o `model` principal falhar
   *  (5xx, timeout, content vazio). Pode ser []. */
  fallbackModels: string[];
  /** Modelo barato usado pelo RAG Gate pra decidir se a msg precisa de busca. */
  ragGateModel: string;
  maxTokens: number;
  /** Temperatura padrão da conta — usada quando o modelo em uso não tem
   *  entrada em `modelTemperatures`. */
  temperature: number;
  /** Temperatura POR MODELO (chave = model id, ex.: "openai/gpt-4.1-mini").
   *  Vale para o modelo principal E para os de fallback — a resolução é feita
   *  por modelo em cada chamada. Modelo ausente cai em `temperature`. Vem de
   *  account_llm_config.model_temperatures. */
  modelTemperatures: Record<string, number>;
  /** Chave OpenRouter já descriptografada. */
  orKey: string;

  /** Integrações disponíveis (true = habilitado). */
  integrations: {
    clinicorp: boolean;
    clinup: boolean;
    googleCalendar: boolean;
    clinicExperts: boolean;
    escalation: boolean;
    /** Planilha Google conectada E com ao menos uma planilha cadastrada.
     *  Conexão sem planilha configurada não gera tool (não há o que consultar). */
    googleSheets: boolean;
  };

  /** Planilhas Google consultáveis pelo agente (tabela de preços, procedimentos,
   *  convênios...). Com 2+ entradas, a tool ganha o parâmetro `planilha` (enum
   *  dos labels) e o agente escolhe pela `descricao`. */
  googleSheets: {
    label: string;
    spreadsheetId: string;
    aba?: string;
    descricao?: string;
  }[];

  /** Agendas Google selecionadas (vazio = agenda única via calendar_id padrão).
   *  Com 2+ entradas, o scheduler injeta o parâmetro `agenda` (enum dos labels)
   *  e o agente escolhe qual usar conforme as regras do prompt. */
  googleAgendas: {
    label: string;
    calendarId: string;
    descricao?: string;
    duracaoMinutos?: number;
    businessHoursJson?: string;
    umaPorDia?: boolean;
    diasUmaPorDia?: string[];
    granularidadeMinutos?: number;
    bufferMinutos?: number;
    bufferDias?: string[];
    tituloTemplate?: string;
    descricaoTemplate?: string;
  }[];

  /** Profissionais configurados no Clinic Experts (a API não expõe expediente
   *  próprio — quem sabe os dias/horas de cada um é a nossa config). Usado
   *  internamente pelo tool file para listar horários; o LLM NUNCA escolhe
   *  profissional diretamente (igual ao Clinicorp — o slot escolhido já carrega
   *  o professional_uuid certo). */
  clinicExpertsProfessionals: {
    uuid: string;
    name: string;
    duracaoMinutos?: number;
    businessHoursJson?: string;
  }[];

  /** Unidades do Clinic Experts (multi-unidade, migração 0053). Vazio = conta
   *  de unidade única (config top-level, comportamento original). Com 2+ o
   *  agente recebe o parâmetro `agenda` (enum dos labels — o MESMO contrato do
   *  multi-agenda Google) e a unidade fica travada em
   *  lead_data.selected_agenda. Sem tokens aqui — só metadados. */
  clinicExpertsUnidades: {
    label: string;
    descricao?: string;
    professionalsCount: number;
  }[];

  /** Profissionais habilitados no Clinup. Diferente do Clinic Experts, a API do
   *  Clinup JÁ devolve os horários livres reais de cada um — o expediente aqui
   *  é restrição opcional. Usado só para diagnosticar "0 horários" (0
   *  profissionais configurados vs agenda realmente cheia); o LLM nunca escolhe
   *  profissional, o slot escolhido já carrega o id certo. */
  clinupProfessionals: {
    id: string;
    name: string;
    duracaoMinutos?: number;
    businessHoursJson?: string;
  }[];

  /** Histórico de mensagens já filtrado (sem fallbacks determinísticos). */
  history: { role: "user" | "assistant"; content: string }[];

  /** Modo treinador: pula efeitos colaterais (não aplica tags Helena, não
   *  cria eventos no GCal/Clinicorp). Usado para simular o agente sem tocar
   *  em nada externo. */
  dryRun?: boolean;

  /** Modo teste (settings.test_mode): desabilita SOMENTE a escrita de tags no
   *  CRM (interesse, status, "IA Desligada"). As ferramentas continuam vivas
   *  (agenda, mídia) — o objetivo é testar conversa + tools sem sujar o CRM.
   *  Diferente de dryRun, que também bloqueia tools/eventos. */
  disableTags?: boolean;

  /** Opção agenda_so_apos_valores ligada e a equipe ainda não apresentou valores
   *  nesta conversa: a agenda está fechada para a IA (as integrações de agenda
   *  já chegam desligadas) e o qualifier recebe a linha de agenda fechada.
   *  Ver comercial-com-equipe.ts. */
  agendaTravadaAteValores?: boolean;
}

/** Resultado padronizado de um sub-agente. */
export interface AgentResult {
  /** Texto a ser entregue ao usuário. */
  reply: string;
  /** Próximo stage proposto (orchestrator valida e pode bloquear). */
  next_stage: Stage;
  /** Patch parcial em lead_data — campos undefined são preservados. */
  lead_data_patch?: Partial<LeadData>;
  /** Diagnóstico (não enviado ao usuário; só logging). */
  reasoning?: string;
  /** Marca esta reply como fallback determinístico (não vai para histórico da LLM). */
  is_fallback?: boolean;
  /** Tools executadas neste turn (para logging). */
  tools_called?: string[];
  /** Total de tokens de entrada consumidos em todas as chamadas LLM deste turn. */
  tokens_in?: number;
  /** Dos tokens_in, quantos vieram do prompt cache (lidos a ~10% do preço). */
  tokens_cached?: number;
  /** Tokens gravados no prompt cache neste turn (pagos a 1,25× ou 2×). */
  tokens_cache_write?: number;
  /** Total de tokens de saída gerados em todas as chamadas LLM deste turn. */
  tokens_out?: number;
  /** Custo total em USD de todas as chamadas LLM deste turn (via usage.cost da OpenRouter). */
  cost_usd?: number;
  /**
   * Telemetria estruturada do turn (intervenções determinísticas, blocos,
   * sanitizers etc). Propagada do sub-agente até `messages.meta` no
   * orchestrator. Exemplos:
   *  - { preflight_blocked: true, dirty_fields: ["child_name"] }
   */
  telemetry?: Record<string, unknown>;
}

/**
 * Duração do prompt cache (Anthropic) escolhida por conta: `agents.settings.cache_ttl`.
 *
 * O prefixo cacheado é o mesmo para TODAS as conversas da conta, então com
 * volume de turnos ao longo do dia o cache de 1 h fica quente quase sempre.
 * Com 5 min (padrão), cada lead que demora mais que isso pra responder paga a
 * regravação inteira (~1/3 dos turnos na Bomfim, 70% do custo). A gravação
 * de 1 h custa 2× em vez de 1,25×, então só vale para contas com tráfego
 * contínuo — por isso é opt-in por conta, não global.
 */
export function cacheTtlFromSettings(settings: Record<string, string> | null | undefined): "1h" | undefined {
  return (settings?.cache_ttl ?? "").trim().toLowerCase() === "1h" ? "1h" : undefined;
}
