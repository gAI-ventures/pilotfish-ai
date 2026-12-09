"""The shapes the REST API takes and gives (https://pilotfish.gai.ventures/docs/api).

Field names are the API's own (camelCase). These are ``TypedDict``s for editor help only: the client returns the
API's JSON as plain dicts, extra fields included, and never checks them against these shapes.
"""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional, TypedDict, Union

TaskStatus = Literal["queued", "running", "needs_input", "done", "failed", "cancelled"]
# How a task was started: the web app, the REST API, the TypeScript SDK or this one (``sdk_python``), the managed MCP,
# a schedule, a batch, a connector's tool call (``connector``), an errand (``errand``) or pilotfish's own check of a
# connector (``maintainer``) or a Builder session's rehearsal (``builder``); ``unknown`` for a task from before
# pilotfish recorded it (11 Nov 2026). A list leaves out ``maintainer`` and ``builder`` unless it asks for that source.
TaskSource = Literal["app", "api", "sdk_ts", "sdk_python", "mcp", "schedule", "batch", "connector", "errand", "maintainer", "builder", "unknown"]
BatchStatus = Literal["running", "done", "cancelled", "stopped"]


class PreApproved(TypedDict, total=False):
    """What a task may do without asking: only with the person's explicit say-so."""

    kinds: List[Literal["pay", "delete", "send", "transfer", "cancel"]]
    maxAmount: float
    currency: str
    hosts: List[str]


class UploadFile(TypedDict, total=False):
    """A file for the task to upload or read: its bytes in base64 (up to 10 files, 25 MB in all)."""

    name: str
    type: str
    data: str


class TaskRequest(TypedDict, total=False):
    """POST /jobs: a task and its settings. Only ``task`` is needed; any other field the API takes may be added."""

    task: str
    startUrl: str
    model: str
    maxSteps: int
    timeoutMs: int
    region: str
    sites: List[str]
    login: str
    accounts: Dict[str, str]
    identity: str
    deviceOs: Literal["windows", "macos", "linux"]
    credentials: List[str]
    preApproved: PreApproved
    allowedHosts: List[str]
    stealth: bool
    solve: bool
    askMode: Literal["auto", "manual", "accept_all"]
    #: How hard the task thinks and checks: "low", "medium", "high" (the default) or "extra". Kept by follow-ups.
    reasoning: Literal["low", "medium", "high", "extra"]
    proxy: str
    webhookUrl: str
    outputSchema: Dict[str, Any]
    trial: bool
    files: List[UploadFile]


#: The ways a sign-in page can offer, as ``Question["signIn"]["ways"]`` lists them (the API's own list, kept equal to it
#: by the API's tests). ``password``: an email, phone or username and a password. ``phone_code``: a phone number and a
#: code sent by text. ``email_code``: an email address and a code or link sent there. ``identifier_first``: the email,
#: phone or username first, the rest on the site's next page. ``passkey``: a passkey, in the browser.
SIGN_IN_WAYS = ("password", "phone_code", "email_code", "identifier_first", "passkey")
SignInWay = Literal["password", "phone_code", "email_code", "identifier_first", "passkey"]


class SignInAsk(TypedDict, total=False):
    """A sign-in question's ways (``Question["signIn"]``, category ``login``), read from the live page when it was asked.

    Show the person these and no others; the details themselves are typed on ``answerUrl``. Read it with
    ``pilotfish.sign_in_of``, which checks it.
    """

    #: In the page's order, the way its own form shows first leading. Empty with no ``providers``: it could not be read.
    ways: List[SignInWay]
    #: Providers it offers by name ("Google", "Apple"), done in the browser.
    providers: List[str]
    #: The way the form opens on: the person's when the page offers it, else the page's first. One of ``ways``.
    opensOn: SignInWay
    #: The way the person asked for that the page does not offer (never one of ``ways``).
    asked: SignInWay
    #: The page's own words for its sign-in.
    pageWords: str
    #: When nothing could be read: the page's own sign-in buttons ("Sign in with SSO"), each an answer in words.
    choices: List[str]
    #: The person's saved accounts with providers the page offers (``{"provider": "Google", "account": "n•••@example.com"}``):
    #: offer them first; one picked is sent as ``{"type": "saved_account", "provider": ...}``.
    accounts: List[Dict[str, str]]
    #: The email, phone or username the person already gave in this sign-in, masked: only the password is asked now.
    identifier: str
    #: The person said they sign in themselves: open on the browser (the answer page's live view).
    byPerson: bool


class ReplyOption(TypedDict, total=False):
    """One answer a question offers: its words, and the answer to send when the person picks it, as it is."""

    label: str
    answer: Dict[str, Any]
    #: A line to show under it ("Saved on the site").
    detail: str
    #: The one to suggest (a payment's usual way).
    suggested: bool


class QuestionReply(TypedDict, total=False):
    """How a question is answered, as the app's card and the answer page offer it.

    Show ``options`` as buttons or a numbered list and send the picked one's ``answer``; with ``own``, a box for the
    person's own words: ``own["as"]`` ``text`` sends ``{"type": "text", "text": ...}``, ``fields`` one text with every
    field's answer (``fields_answer(question["fields"], values)``), ``upi`` ``{"type": "pay", "choice": "new_upi",
    "upi": ...}``. ``where``: ``chat``, you may ask the person in your UI or chat; ``page``, only they type it (a code,
    a password, a card), on ``answerUrl``, never in a chat; ``browser``, they do it in the live browser ``answerUrl``
    shows, then ``done``. ``{"type": "cancel"}`` always stops waiting on the question.
    """

    where: str
    options: List[ReplyOption]
    own: Dict[str, str]


class Question(TypedDict, total=False):
    """A question a task is waiting on (status ``needs_input``). Codes and passwords are answered on ``answerUrl``."""

    id: str
    kind: str
    #: For a hand-off: what the page shows (``login``, ``captcha``, ``otp``...).
    category: str
    message: str
    text: str
    question: str
    options: List[str]
    #: How it is answered: the answers to offer, each with what to send, and where. See ``QuestionReply``.
    reply: QuestionReply
    #: Several things asked at once, in order, each with its likely answers. Answer them with ``fields_answer``.
    fields: List[Dict[str, Any]]
    #: A sign-in (category ``login``): the ways its page offers.
    signIn: SignInAsk
    askedAt: int
    expiresAt: int


class TaskResult(TypedDict, total=False):
    """What a finished task found."""

    success: bool
    result: str
    outcome: str
    stopReason: str
    steps: int
    data: Dict[str, Any]
    dataError: Dict[str, Any]
    error: str
    report: Dict[str, Any]
    picks: List[str]
    sources: List[Dict[str, Any]]
    blocked: Dict[str, Any]
    paused: bool
    next: str
    costUsd: float


class Cost(TypedDict, total=False):
    modelUsd: float
    proxyUsd: float
    browserUsd: float
    captchaUsd: float
    totalUsd: float


class SessionWait(TypedDict, total=False):
    """A task waiting for another run on the same account's session: it starts by itself when the runs before it end."""

    reason: Literal["session_busy"]
    site: str
    since: int
    ahead: int
    message: str


class Task(TypedDict, total=False):
    """A task (a job) as the API shows it."""

    id: str
    threadId: str
    status: TaskStatus
    task: str
    question: Optional[Question]
    result: Optional[TaskResult]
    createdAt: int
    updatedAt: int
    finishedAt: Optional[int]
    project: str
    identity: str
    source: TaskSource
    paused: bool
    next: Literal["continue", "answer", "sign_in", "retry_region"]
    url: str
    appUrl: str
    answerUrl: str
    settings: Dict[str, Any]
    cost: Cost
    control: Optional[str]
    live: Optional[Dict[str, Any]]
    waiting: SessionWait


class TaskEvent(TypedDict, total=False):
    """One of a task's events (steps, questions, files...)."""

    seq: int
    at: int
    type: str
    data: Dict[str, Any]


class Answer(TypedDict, total=False):
    """An answer to a task's question: ``{"type": "yes"|"no"|"done"|"skip"|"cancel"|"resend"|"signup"|"text"|"code"|
    "credentials"|"code_login"|"identifier"|"saved_account"|"pay", ...}``. A code or login sent here reaches only the run's
    secret store (never the model, events or webhooks); a payment's card numbers go on ``answerUrl`` only. ``credentials``
    with no ``username`` is the password alone, for the identifier already given (``signIn["identifier"]``);
    ``identifier`` is an email or phone alone for a page that asks for it first; ``saved_account`` (with ``provider``)
    signs in with one of ``signIn["accounts"]``."""

    type: Literal["yes", "no", "done", "skip", "cancel", "resend", "signup", "text", "code", "credentials", "code_login", "identifier", "saved_account", "pay"]
    text: str
    code: str
    reason: str
    username: str
    password: str
    provider: str
    identifier: str
    channel: Literal["sms", "email"]
    choice: str
    upi: str
    save: bool


class SessionFile(TypedDict, total=False):
    """A file of a task's session (attached, or downloaded by the run)."""

    id: str
    name: str
    mime: str
    size: int
    origin: str
    url: str
    createdAt: int


class FollowUpRequest(TypedDict, total=False):
    """A follow-up: the next instruction in the same session (same browser while it is kept, same sign-ins)."""

    text: str
    model: str
    region: str
    outputSchema: Optional[Dict[str, Any]]
    files: List[UploadFile]
    login: Dict[str, Any]
    askMode: Literal["auto", "manual", "accept_all"]
    #: This turn's reasoning; omitted keeps the session's.
    reasoning: Literal["low", "medium", "high", "extra"]


class BatchRequest(TypedDict, total=False):
    """POST /batches: up to 100 tasks, run one after another."""

    tasks: List[Union[str, TaskRequest]]
    defaults: Dict[str, Any]
    name: str
    webhookUrl: str


class BatchItem(TypedDict, total=False):
    index: int
    task: str
    status: str
    jobId: Optional[str]
    error: str
    costUsd: float
    result: Optional[TaskResult]
    startedAt: Optional[int]
    endedAt: Optional[int]
    appUrl: str
    #: Where a person answers the task's questions (the batch's maker only; never in a webhook).
    answerUrl: str


class BatchCounts(TypedDict, total=False):
    total: int
    pending: int
    running: int
    done: int
    failed: int
    cancelled: int
    skipped: int


class Batch(TypedDict, total=False):
    id: str
    name: Optional[str]
    status: BatchStatus
    reason: str
    counts: BatchCounts
    costUsd: float
    project: str
    createdAt: int
    updatedAt: int
    finishedAt: Optional[int]
    url: str
    items: List[BatchItem]


class IdentityLogin(TypedDict, total=False):
    credential: str
    site: str
    account: str
    username: str
    hasPassword: bool
    hasTotp: bool
    default: bool


class Identity(TypedDict, total=False):
    """One of your product's end users, in a shared project: their own logins, sessions, IP address and device."""

    id: str
    label: str
    externalUserId: Optional[str]
    project: str
    country: Optional[str]
    deviceOs: Optional[Literal["windows", "macos", "linux"]]
    email: Optional[str]
    saveLogins: bool
    createdAt: int
    lastUsedAt: Optional[int]
    logins: List[IdentityLogin]
    signedIn: List[Dict[str, str]]
    existed: bool


class IdentityCreate(TypedDict, total=False):
    label: str
    externalUserId: str
    country: Optional[str]
    deviceOs: Optional[Literal["windows", "macos", "linux"]]
    email: Optional[str]
    saveLogins: bool


class CredentialCreate(TypedDict, total=False):
    site: str
    username: str
    password: str
    totp: str
    otp: Literal["email", "sms"]
    account: str
    default: bool


class LoginLink(TypedDict, total=False):
    url: str
    expiresAt: int
    sites: List[str]
    webhookUrl: str


class SavedTaskOptions(TypedDict, total=False):
    """The settings a saved task keeps."""

    startUrl: str
    region: str
    sites: List[str]
    login: str
    accounts: Dict[str, str]
    preApproved: PreApproved
    model: str
    allowedHosts: List[str]
    stealth: bool
    solve: bool
    askMode: Literal["auto", "manual", "accept_all"]
    reasoning: Literal["low", "medium", "high", "extra"]
    outputSchema: Dict[str, Any]


class SavedTask(TypedDict, total=False):
    id: str
    name: str
    task: str
    options: SavedTaskOptions
    runs: int
    lastRunAt: Optional[int]


class ScheduleRule(TypedDict, total=False):
    """When a schedule runs: ``repeat`` once (with ``date``), hourly (every ``every`` hours, 1, 2, 3, 4, 6, 8 or 12, from
    ``time``'s hour at its minute, on ``days`` when given), daily, weekdays, weekly (with ``days``, 1 = Monday) or
    monthly (with ``day``, 1-28), at ``time`` (HH:MM) in ``tz``."""

    repeat: Literal["once", "hourly", "daily", "weekdays", "weekly", "monthly"]
    time: str
    tz: str
    date: str
    days: List[int]
    day: int
    every: int


class Schedule(TypedDict, total=False):
    savedTaskId: str
    rule: ScheduleRule
    paused: bool
    nextRunAt: Optional[int]
    lastRunAt: Optional[int]
    lastStatus: Optional[str]
    describe: str
    task: Optional[SavedTask]


class Frame(TypedDict, total=False):
    seq: int
    at: int
    step: int
    label: str
    url: str


class WebhookEvent(TypedDict, total=False):
    """What a webhook delivery's body holds."""

    type: str
    jobId: str
    batchId: str
    errandId: str
    runId: str
    at: int
    data: Dict[str, Any]


Usage = Dict[str, Any]
"""GET /me/usage: spending by kind, day, model and task, and what is left of an allowance."""


# A tool's health: ``unchecked`` (never checked yet), ``healthy`` (its last check passed), ``needs_repair`` (the site
# changed or the output was wrong), ``repairing``, ``broken`` (a repair failed), ``blocked`` (the site refused access: a
# bot check, signed out; not the tool's fault). A connector's is its worst tool's, ``empty`` with no tools.
ToolHealth = Literal["unchecked", "healthy", "needs_repair", "repairing", "broken", "blocked"]


class Connector(TypedDict, total=False):
    """A connector: a site as typed tools (pilotfish's own ``catalog``, or your project's ``workspace``). ``mcp`` is its
    own MCP server's address, ``rest`` its tools' REST address."""

    id: str
    slug: str
    site: str
    name: str
    description: str
    kind: Literal["catalog", "workspace"]
    health: str
    signIn: Literal["supported", "none"]
    #: On for this account: a connector whose tools sign in is enabled once its site has a saved login or signed-in session.
    enabled: bool
    tools: int
    editable: bool
    checks: bool
    mcp: str
    rest: str
    createdAt: int
    updatedAt: int


class ConnectorTool(TypedDict, total=False):
    """One tool: its input and output (JSON Schema), whether it changes anything (``effect`` ``write``: ``dryRun`` stops
    before the final step), whether it runs signed in (``signIn`` ``required``), and its health."""

    name: str
    title: str
    description: str
    effect: Literal["read", "write"]
    signIn: Literal["none", "required"]
    input: Dict[str, Any]
    output: Dict[str, Any]
    version: int
    status: ToolHealth
    lastCheckAt: Optional[int]
    lastOkAt: Optional[int]
    brokenSince: Optional[int]
    cause: Optional[str]


class ConnectorDetail(Connector, total=False):
    toolList: List[ConnectorTool]


class ConnectorQuestion(TypedDict, total=False):
    id: str
    kind: str
    message: str


class ConnectorCall(TypedDict, total=False):
    """A tool's call (a pilotfish task: billed like one, in History with its replay). ``ok`` is None while it runs, then
    True with ``data`` (the tool's output), or False with ``cause`` (``site_changed``, ``quiet_wrong``, ``tool_bug``,
    ``access``, ``input``, ``infrastructure``), ``code`` and ``message``."""

    id: str
    status: TaskStatus
    connector: str
    tool: str
    version: int
    dryRun: bool
    ok: Optional[bool]
    data: Dict[str, Any]
    cause: str
    code: str
    message: str
    failedStep: Dict[str, Any]
    stoppedBeforeFinal: Dict[str, Any]
    account: str
    costUsd: float
    createdAt: int
    finishedAt: Optional[int]
    appUrl: str
    answerUrl: str
    question: ConnectorQuestion


class ErrandStepSummary(TypedDict, total=False):
    """A step as an errand's list shows it: a connector tool (``tool``: "<connector>/<tool>") or an agent task."""

    id: str
    tool: str
    task: str
    approval: str
    onlyIfChanged: bool


class ErrandSchedule(TypedDict, total=False):
    """An errand's schedule: the same rules as a saved task's; each run takes ``input``."""

    rule: ScheduleRule
    describe: str
    paused: bool
    nextRunAt: Optional[int]
    lastRunAt: Optional[int]
    lastStatus: Optional[str]
    lastRunId: Optional[str]
    lastError: Optional[str]
    input: Dict[str, Any]
    warnings: List[Dict[str, Any]]


class ErrandBlock(TypedDict, total=False):
    """A step whose connector tool needs repair. While an errand's ``blocked`` is not empty it is disabled: a run is
    refused (409 ``errand_blocked``) and a scheduled run is recorded blocked."""

    step: str
    connector: str
    connectorId: str
    tool: str
    status: str
    text: str


class BuilderSession(TypedDict, total=False):
    """A Builder session: Claude building a connector, a tool or an errand, or repairing a tool, watched live in the app
    (``appUrl``: /connectors/sessions/<id>). ``skillsVersion``: the skill set it runs on."""

    id: str
    kind: str
    state: str
    plan: Any
    skillsVersion: str
    connectorId: Optional[str]
    toolId: Optional[str]
    appUrl: str


class Skill(TypedDict, total=False):
    """One Builder skill with the lessons it has learned; ``body`` (its text) comes with get_skill."""

    name: str
    description: str
    version: str
    body: str
    lessons: Any


class Errand(TypedDict, total=False):
    """A saved workflow of connector tool calls and agent tasks. Each change of its spec is a new ``version``; ``spec`` and
    ``resolved`` (each tool step as the connector and tool it names) come with one errand."""

    id: str
    name: str
    description: str
    version: int
    steps: List[ErrandStepSummary]
    tools: List[str]
    inputs: Dict[str, Any]
    spec: Dict[str, Any]
    resolved: Dict[str, Dict[str, Any]]
    webhookUrl: Optional[str]
    runs: int
    lastRunAt: Optional[int]
    schedule: Optional[ErrandSchedule]
    project: str
    createdAt: int
    updatedAt: int
    url: str
    appUrl: str
    blocked: List[ErrandBlock]


# ``waiting``: on a person's yes (``wait["kind"]`` approval) or a tool's repair (``repair``); the others are where it ended.
ErrandRunState = Literal["running", "waiting", "done", "failed", "stopped", "cancelled"]


class ErrandRunStep(TypedDict, total=False):
    """One step of a run. ``jobs``: every task it made (a retry, the agent's read while the tool waits for repair, which
    sets ``assisted``)."""

    id: str
    kind: Literal["tool", "task"]
    tool: str
    state: Literal["queued", "waiting_approval", "waiting_repair", "starting", "running", "done", "failed", "skipped"]
    jobId: Optional[str]
    jobs: List[str]
    output: Any
    error: str
    assisted: bool
    stoppedBeforeFinal: Dict[str, Any]
    attempts: int
    startedAt: Optional[int]
    endedAt: Optional[int]


class ErrandRunWait(TypedDict, total=False):
    """What a waiting run waits for: ``approval`` (the step, its tool, site and input) or ``repair`` (until when)."""

    kind: Literal["approval", "repair"]
    step: str
    index: int
    tool: str
    site: str
    input: Any
    until: int
    since: int


class ErrandRun(TypedDict, total=False):
    """A run of an errand. ``error`` is ``<code>: <message>`` (``declined``, ``write_unknown``, ``repair_timeout``,
    ``template``...); ``unchanged``: a watch that found nothing new (the later steps were skipped)."""

    id: str
    errandId: str
    errand: Optional[str]
    version: int
    state: ErrandRunState
    source: str
    dryRun: bool
    input: Dict[str, Any]
    output: Any
    unchanged: bool
    error: str
    wait: ErrandRunWait
    steps: List[ErrandRunStep]
    costUsd: float
    startedAt: int
    updatedAt: int
    endedAt: Optional[int]
    appUrl: str
