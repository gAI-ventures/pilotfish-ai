// @pilotfish/agent — Claude-driven browser agent with evidence-returning tools.
export { Agent, QUESTION_SYSTEM, ACCEPT_ALL_REFUSAL, askModeNote, siteToolsFirstLines, type SiteToolRun, type SiteToolsFirst } from "./agent.js";
export { TOP_LAPS, narration, TOOL_MARKUP, answeredBefore, questionWords, BLANK_NOTE, PAGE_NOTE_TOOLS } from "./agent.js";
export { EMAILED_CODE, TEXTED_CODE } from "./agent.js";
export { locateIn, type Locator } from "./agent.js";
export { TYPED_SECRET_MARK } from "./secrets.js";
export type { AgentOptions, AgentRead, AgentResult, PageNoteTools, StepEvent, TargetDesc, ActOutcome, ActOptions, ActFacts, Expectation, ExpectStatus, ConsentWatcher, CodeQuery, CodeFound, CodeChannel, QuestionLabel, AskMode } from "./agent.js";
export { buildTools, DEFAULT_TOOLS, ToolInputs } from "./tools.js";
export type { ToolName, ToolInput } from "./tools.js";
export { SecretBroker } from "./secrets.js";
export type { SecretSpec } from "./secrets.js";
export { approvedByWords, asksForWrite, DefaultPolicy, holdsBack, isPrivateHost, namedFor, namedObject, objectShown, objectWords, parseMoney, totalFromText } from "./policy.js";
export type { ActionPolicy, ActionContext, PolicyDecision, DefaultPolicyOptions, PreApproval, WriteKind, Money } from "./policy.js";
export { gateLabel } from "./policy.js";
export { commitOutcome, keepPersonWords, personWordsOf, precommitFact, verifyBeforeCommit, PRECOMMIT_SYSTEM } from "./precommit.js";
export type { CommitKind, FieldCheck, FieldModel, PageFacts, PersonWords, PrecommitEvent, PrecommitHints, PrecommitOptions, PrecommitResult } from "./precommit.js";
export { SYSTEM_PROMPT, SYSTEM_PROMPT_FAST } from "./prompt.js";
export { TabManager } from "./tabs.js";
export type { InterventionContext, InterventionRequest, InterventionResponse, InterruptionCleared, SignupDetails, SiteInterruptions, ChallengeSolveRequest, ChallengeSolveOutcome, PreparedSolve, SolveChallenge } from "./interventions.js";
export { hostMatches, InterruptionStats, isPuzzle, neverAutomate, NEVER_AUTOMATE_HOSTS } from "./interventions.js";
export type { CodeLoginResponse, SignInHowResponse } from "./interventions.js";
export {
  FORM_WAYS,
  looksLikePhone,
  parseSignInAsk,
  readSignIn,
  SIGN_IN_HOW_CHOICES,
  SIGN_IN_WAY_WORDS,
  SIGN_IN_WAYS,
  signInAnswerProblem,
  signInAsk,
  SignInAskSchema,
  signInHasForm,
  signInLoginProviders,
  providerSite,
  providerOfSite,
  PROVIDER_SITES,
  signInHowQuestion,
  signInHowWords,
  signInIdentifierIn,
  signInPreference,
  signInUnclear,
  signInWaysText,
  signsInThemselves,
  namesProvider,
  withSignInContext,
  type SavedProviderAccount,
  type SignInAsk,
  type SignInPreference,
  type SignInSeen,
  type SignInWay,
} from "./sign-in.js";
export {
  CODE_EXPIRED,
  CODE_PENDING_MS,
  chooseSignInMethod,
  fieldTakes,
  identifierFits,
  identifierKindOf,
  identifierMismatch,
  OTHER_WAYS,
  SEND_CODE_CONTROL,
  sendsCode,
  SIGN_IN_WHEN_NEEDED,
  signInFirstAsked,
  SignInFlows,
  unresolvedPlaceholders,
  wordsIdentifier,
  type FieldTakes,
  type IdentifierKind,
  type MethodChoice,
  type SavedLoginShape,
  type SignInMethod,
  type SignInStage,
} from "./sign-in-flow.js";
export { UsageMeter, kTokens, costOf, registerModelPrice } from "./usage.js";
export { challengePolicy, challengePolicyFromEnv, DEFAULT_CHALLENGE_POLICY, MIN_POLL_MS } from "./challenge-policy.js";
export type { ChallengePolicy, ChallengePolicyOptions, ChallengePolicyOverride } from "./challenge-policy.js";
export { Budget, BudgetExceededError, budgetFromEnv, defaultClient, guardClient, processBudget, setProcessBudget, type DailyCap } from "./budget.js";
export type { ModelRate, Usage } from "./usage.js";
export { registerModelProvider, modelProvider, DEFAULT_MODEL_PROVIDER, NO_PROVIDER_MESSAGE, type ModelProvider, type ClientOptions } from "./model-provider.js";
export { BANK_WORDS, bankNoteFor, maskVpa, payChoices, payFieldKind, payFieldRefusal, payKindOf, payWays, qrNode, readPayStage, savedMarks, shownWay, unofferedNote, vpaHash, PAY_PLACEHOLDERS } from "./pay-flow.js";
export type { PayAnswer, PayAsk, PayChoice, PayKind, PayStage, PayValues, SavedPayMethod } from "./pay-flow.js";
export { PAY_FLOW_MS, PAY_PENDING_MS } from "./agent.js";
