"""The hosted clients (sync and async) against a scripted transport: requests as the API takes them, typed errors from
the error envelope, retries (429 after retryAfterS whatever the method; 5xx and network failures for reads only),
wait, stream, pages, batches, downloads. Mirrors packages/sdk/src/client.test.ts."""

from __future__ import annotations

import asyncio
import inspect
import json
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional

import httpx
import pytest

import pilotfish
import pilotfish.client as client_mod
from pilotfish import (
    AsyncPilotfish,
    AuthenticationError,
    BadRequestError,
    ConflictError,
    ConnectionError,
    NotFoundError,
    PaymentRequiredError,
    PermissionDeniedError,
    Pilotfish,
    PilotfishError,
    RateLimitError,
    ServerError,
    WaitTimeoutError,
)


@dataclass
class Call:
    method: str
    url: httpx.URL
    headers: Dict[str, str]
    body: Any


Answer = Callable[[httpx.Request], httpx.Response]


class Scripted:
    def __init__(self, answers: List[Answer]) -> None:
        self.answers = list(answers)
        self.calls: List[Call] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        content = request.read()
        self.calls.append(Call(request.method, request.url, dict(request.headers), json.loads(content) if content else None))
        if not self.answers:
            raise AssertionError(f"no answer scripted for {request.method} {request.url.path}")
        return self.answers.pop(0)(request)

    def client(self, mode: str = "sync", **o: Any) -> Any:
        transport = httpx.MockTransport(self.handler)
        if mode == "async":
            return AsyncPilotfish(api_key="pf_test", base_url="https://api.example/", http_client=httpx.AsyncClient(transport=transport), **o)
        return Pilotfish(api_key="pf_test", base_url="https://api.example/", http_client=httpx.Client(transport=transport), **o)


def scripted(*answers: Answer) -> Scripted:
    return Scripted(list(answers))


def js(body: Any, status: int = 200, headers: Optional[Dict[str, str]] = None) -> Answer:
    return lambda _r: httpx.Response(status, json=body, headers=headers or {})


def raw(content: bytes, status: int = 200, headers: Optional[Dict[str, str]] = None) -> Answer:
    return lambda _r: httpx.Response(status, content=content, headers=headers or {})


def fail(message: str = "fetch failed") -> Answer:
    def f(r: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(message, request=r)

    return f


def job(**o: Any) -> Dict[str, Any]:
    return {"id": "job_1", "threadId": "job_1", "status": "queued", "task": "t", "question": None, "result": None, "createdAt": 1, "updatedAt": 1, "finishedAt": None, **o}


def resolve(x: Any) -> Any:
    """The value of a sync call, or of an async one run to its end."""
    return asyncio.run(x) if inspect.isawaitable(x) else x


def collect(it: Any) -> List[Any]:
    if hasattr(it, "__aiter__"):

        async def go() -> List[Any]:
            return [x async for x in it]

        return asyncio.run(go())
    return list(it)


def raises(x: Callable[[], Any]) -> BaseException:
    try:
        resolve(x())
    except BaseException as e:  # noqa: BLE001
        return e
    raise AssertionError("expected an exception")


@pytest.fixture(autouse=True)
def instant(monkeypatch: pytest.MonkeyPatch) -> List[float]:
    """No real waiting: every sleep is recorded instead."""
    slept: List[float] = []

    async def asleep(s: float) -> None:
        slept.append(s)

    monkeypatch.setattr(client_mod, "_sleep", lambda s: slept.append(s))
    monkeypatch.setattr(client_mod, "_asleep", asleep)
    return slept


MODES = ["sync", "async"]


def test_needs_a_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("PILOTFISH_API_KEY", raising=False)
    for cls in (Pilotfish, AsyncPilotfish):
        with pytest.raises(PilotfishError, match="No API key") as e:
            cls()
        assert e.value.code == "no_api_key"
    monkeypatch.setenv("PILOTFISH_API_KEY", "pf_env")
    monkeypatch.setenv("PILOTFISH_BASE_URL", "https://env.example//")
    pf = Pilotfish()
    assert pf.base_url == "https://env.example"
    assert pf._api_key == "pf_env"
    pf.close()
    monkeypatch.delenv("PILOTFISH_BASE_URL")
    assert Pilotfish().base_url == "https://pilotfish-be.gai.ventures"


@pytest.mark.parametrize("mode", MODES)
def test_sends_the_key_with_each_request_to_the_base_url(mode: str) -> None:
    s = scripted(js(job(), 201))
    t = resolve(s.client(mode).tasks.create({"task": "find the lamp", "maxSteps": 12, "outputSchema": {"type": "object"}}))
    assert t["id"] == "job_1"
    c = s.calls[0]
    assert c.method == "POST"
    assert str(c.url) == "https://api.example/jobs"
    assert c.headers["authorization"] == "Bearer pf_test"
    assert c.headers["user-agent"] == f"pilotfish-sdk-python/{pilotfish.__version__}"
    assert c.headers["content-type"] == "application/json"
    assert "x-pilotfish-project" not in c.headers
    assert "accept" in c.headers
    assert c.body == {"task": "find the lamp", "maxSteps": 12, "outputSchema": {"type": "object"}}


@pytest.mark.parametrize("mode", MODES)
def test_task_words_and_keyword_fields(mode: str) -> None:
    s = scripted(js(job(), 201), js(job()))
    c = s.client(mode)
    resolve(c.tasks.create("find the lamp", startUrl="https://shop.example", maxSteps=5))
    resolve(c.tasks.get("job/1"))
    assert s.calls[0].body == {"task": "find the lamp", "startUrl": "https://shop.example", "maxSteps": 5}
    assert s.calls[1].url.raw_path == b"/jobs/job%2F1"
    assert s.calls[1].body is None
    assert "content-type" not in s.calls[1].headers


ERROR_CASES = [
    (400, BadRequestError),
    (401, AuthenticationError),
    (402, PaymentRequiredError),
    (403, PermissionDeniedError),
    (404, NotFoundError),
    (409, ConflictError),
    (410, NotFoundError),
    (422, BadRequestError),
    (500, ServerError),
]


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("status,cls", ERROR_CASES)
def test_each_error_status_is_its_class_with_code_hint_docs_fields_and_body(mode: str, status: int, cls: type) -> None:
    fields = [{"path": "task", "message": "too short"}]
    s = scripted(js({"error": "nope", "code": f"c{status}", "hint": "do x", "docs": "https://d", "fields": fields, "balanceUsd": 0}, status))
    err = raises(lambda: s.client(mode, max_retries=0).tasks.create("x"))
    assert type(err) is cls
    assert isinstance(err, PilotfishError)
    assert (err.status, err.code, str(err), err.hint, err.docs, err.fields) == (status, f"c{status}", "nope", "do x", "https://d", fields)
    assert err.body["balanceUsd"] == 0
    assert err.retry_after_s is None


@pytest.mark.parametrize("mode", MODES)
def test_a_body_with_no_code_has_the_status_as_its_code(mode: str) -> None:
    s = scripted(raw(b"gateway", 502))
    err = raises(lambda: s.client(mode, max_retries=0).tasks.create("x"))
    assert isinstance(err, ServerError)
    assert err.code == "502"
    assert str(err) == "HTTP 502"
    t = scripted(raw(b"", 418))
    other = raises(lambda: t.client(mode, max_retries=0).tasks.create("x"))
    assert type(other) is PilotfishError and other.code == "418"


@pytest.mark.parametrize("mode", MODES)
def test_retries_a_429_after_its_retry_after_s_also_for_a_post(mode: str, instant: List[float]) -> None:
    s = scripted(js({"error": "slow down", "code": "start_rate", "retryAfterS": 0}, 429), js(job(), 201))
    assert resolve(s.client(mode).tasks.create("x"))["id"] == "job_1"
    assert [c.method for c in s.calls] == ["POST", "POST"]
    assert instant == [0]


@pytest.mark.parametrize("mode", MODES)
def test_gives_up_on_a_429_after_max_retries_with_a_zero_retry_after_header(mode: str, instant: List[float]) -> None:
    gives = scripted(*[js({"error": "slow down", "code": "rate_limited"}, 429, {"retry-after": "0"}) for _ in range(3)])
    err = raises(lambda: gives.client(mode).tasks.get("job_1"))
    assert isinstance(err, RateLimitError)
    assert err.retry_after_s == 0
    assert err.code == "rate_limited"
    assert len(gives.calls) == 3
    assert instant == [0, 0]


@pytest.mark.parametrize("mode", MODES)
def test_429_waits_are_capped_and_default_to_exponential(mode: str, instant: List[float]) -> None:
    s = scripted(js({"error": "x", "retryAfterS": 600}, 429), js({"error": "x"}, 429), js(job()))
    resolve(s.client(mode).tasks.cancel("job_1"))
    assert instant == [60, 2]
    assert [c.method for c in s.calls] == ["DELETE"] * 3


@pytest.mark.parametrize("mode", MODES)
def test_retries_5xx_and_network_failures_on_reads_only(mode: str, instant: List[float]) -> None:
    read = scripted(js({"error": "boom"}, 503), fail(), js(job(status="done")))
    assert resolve(read.client(mode).tasks.get("job_1"))["status"] == "done"
    assert instant == [0.5, 1.0]
    write = scripted(js({"error": "boom"}, 503))
    assert isinstance(raises(lambda: write.client(mode).tasks.create("x")), ServerError)
    down = scripted(fail())
    err = raises(lambda: down.client(mode).tasks.create("x"))
    assert isinstance(err, ConnectionError)
    assert err.status == 0 and err.code == "connection_error"
    assert isinstance(err.__cause__, httpx.ConnectError)
    gone = scripted(fail(), fail(), fail())
    assert isinstance(raises(lambda: gone.client(mode).tasks.get("job_1")), ConnectionError)
    assert len(gone.calls) == 3


@pytest.mark.parametrize("mode", MODES)
def test_waits_for_the_end_or_a_question_and_times_out_without_stopping_the_task(mode: str) -> None:
    s = scripted(
        js(job(status="running")),
        js(job(status="needs_input", question={"id": "q1", "kind": "confirm"})),
        js(job(status="running")),
        js(job(status="done", result={"success": True, "result": "42"})),
    )
    c = s.client(mode)
    assert resolve(c.tasks.wait("job_1", poll_interval=0.001))["question"]["id"] == "q1"
    assert resolve(c.tasks.wait("job_1", poll_interval=0.001, return_on_question=False))["result"]["result"] == "42"
    slow = scripted(js(job(status="running")))
    err = raises(lambda: slow.client(mode).tasks.wait("job_1", timeout=0))
    assert isinstance(err, WaitTimeoutError)
    assert err.code == "wait_timeout"
    assert not any(c.method == "DELETE" for c in slow.calls)


@pytest.mark.parametrize("mode", MODES)
def test_run_creates_then_waits(mode: str) -> None:
    s = scripted(js(job(), 201), js(job(status="done", result={"result": "ok"})))
    t = resolve(s.client(mode).tasks.run("go", startUrl="https://a.example", poll_interval=0))
    assert t["result"]["result"] == "ok"
    assert s.calls[0].body == {"task": "go", "startUrl": "https://a.example"}


@pytest.mark.parametrize("mode", MODES)
def test_answers_messages_follows_up_continues_and_cancels_with_the_apis_bodies(mode: str) -> None:
    ok = js({"ok": True})
    # A paused task's question is picked up by a new task in the session: answer() gives it back to wait on.
    resumed = js({"ok": True, "resumed": job(id="job_5", status="queued")}, 202)
    s = scripted(ok, ok, ok, resumed, ok, js(job(id="job_2"), 201), js(job(id="job_3"), 201), js(job(id="job_4"), 201), ok)
    c = s.client(mode)
    assert resolve(c.tasks.answer("job_1", "q1", "yes")) == {"ok": True}
    resolve(c.tasks.answer("job_1", "q2", "the blue one"))
    resolve(c.tasks.answer("job_1", "q3", {"type": "code", "code": "123"}))
    assert resolve(c.tasks.answer("job_1", "q4", "resend"))["resumed"]["id"] == "job_5"
    resolve(c.tasks.message("job_1", "use the cheaper one"))
    resolve(c.tasks.follow_up("job_1", {"text": "now the chair", "region": "us"}))
    resolve(c.tasks.follow_up("job_1", "and a table", region="in"))
    resolve(c.tasks.continue_("job_1"))
    resolve(c.tasks.cancel("job_1"))
    assert [f"{x.method} {x.url.path}" for x in s.calls] == [
        "POST /jobs/job_1/answer",
        "POST /jobs/job_1/answer",
        "POST /jobs/job_1/answer",
        "POST /jobs/job_1/answer",
        "POST /jobs/job_1/message",
        "POST /jobs/job_1/followup",
        "POST /jobs/job_1/followup",
        "POST /jobs/job_1/followup",
        "DELETE /jobs/job_1",
    ]
    assert [x.body for x in s.calls] == [
        {"questionId": "q1", "answer": {"type": "yes"}},
        {"questionId": "q2", "answer": {"type": "text", "text": "the blue one"}},
        {"questionId": "q3", "answer": {"type": "code", "code": "123"}},
        {"questionId": "q4", "answer": {"type": "resend"}},
        {"text": "use the cheaper one"},
        {"text": "now the chair", "region": "us"},
        {"text": "and a table", "region": "in"},
        {"text": "Continue the task from where you left off."},
        None,
    ]
    assert pilotfish.CONTINUE_TEXT == "Continue the task from where you left off."


@pytest.mark.parametrize("mode", MODES)
def test_streams_each_event_once_asking_only_for_what_is_new_until_the_task_ends(mode: str) -> None:
    def e(seq: int) -> Dict[str, Any]:
        return {"seq": seq, "at": seq, "type": f"e{seq}", "data": {}}

    s = scripted(js(job(status="running")), js({"events": [e(1), e(2)]}), js(job(status="done")), js({"events": [e(3)]}), js({"events": []}))
    seen = [ev["type"] for ev in collect(s.client(mode).tasks.stream("job_1", poll_interval=0.001))]
    assert seen == ["e1", "e2", "e3"]
    assert [c.url.params.get("after") for c in s.calls if c.url.path.endswith("/events")] == [None, "2", "3"]


@pytest.mark.parametrize("mode", MODES)
def test_pages_through_tasks_by_cursor_and_runs_a_batch_to_its_end(mode: str) -> None:
    s = scripted(js({"jobs": [job(id="a")], "nextCursor": "c1"}), js({"jobs": [job(id="b")], "nextCursor": None}))
    ids = [t["id"] for t in collect(s.client(mode).tasks.iterate(limit=1))]
    assert ids == ["a", "b"]
    assert s.calls[1].url.params.get("cursor") == "c1"
    assert s.calls[0].url.params.get("mine") == "1"
    assert s.calls[0].url.params.get("limit") == "1"
    assert "status" not in s.calls[0].url.params

    def batch(status: str) -> Dict[str, Any]:
        return {"id": "bat_1", "name": None, "status": status, "counts": {"total": 2}, "costUsd": 0, "project": "default", "createdAt": 1, "updatedAt": 1, "finishedAt": None, "url": "u"}

    b = scripted(js(batch("running"), 201), js(batch("running")), js(batch("done")))
    assert resolve(b.client(mode).batches.run(["a", {"task": "b", "region": "us"}], poll_interval=0.001))["status"] == "done"
    assert b.calls[0].body == {"tasks": ["a", {"task": "b", "region": "us"}]}
    named = scripted(js(batch("running"), 201))
    resolve(named.client(mode).batches.create({"tasks": ["a"], "name": "n"}, webhookUrl="https://h.example"))
    assert named.calls[0].body == {"tasks": ["a"], "name": "n", "webhookUrl": "https://h.example"}
    slow = scripted(js(batch("running")))
    assert isinstance(raises(lambda: slow.client(mode).batches.wait("bat_1", timeout=0)), WaitTimeoutError)


@pytest.mark.parametrize("mode", MODES)
def test_lists_return_pages(mode: str) -> None:
    s = scripted(js({"identities": [{"id": "idn_1"}], "nextCursor": None, "total": 1}), js({"batches": [], "nextCursor": "x"}))
    c = s.client(mode)
    page = resolve(c.identities.list(external_user_id="user-42"))
    assert [i["id"] for i in page] == ["idn_1"]
    assert (page.next_cursor, page.total, len(page)) == (None, 1, 1)
    assert s.calls[0].url.params.get("externalUserId") == "user-42"
    bp = resolve(c.batches.list(status="done"))
    assert bp.items == [] and bp.next_cursor == "x"
    assert s.calls[1].url.params.get("status") == "done"


@pytest.mark.parametrize("mode", MODES)
def test_lists_tasks_started_one_way(mode: str) -> None:
    s = scripted(js({"jobs": [{"id": "job_1", "source": "sdk_python"}], "nextCursor": None}))
    page = resolve(s.client(mode).tasks.list(source="sdk_python", limit=5))
    assert [t["source"] for t in page] == ["sdk_python"]
    params = s.calls[0].url.params
    assert (params.get("source"), params.get("mine"), params.get("limit")) == ("sdk_python", "1", "5")


@pytest.mark.parametrize("mode", MODES)
def test_downloads_a_file_with_its_name_and_type(mode: str) -> None:
    s = scripted(
        raw(b"\x01\x02\x03", headers={"content-type": "application/pdf", "content-disposition": "attachment; filename=\"r_sum_.pdf\"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf"}),
        raw(b"x", headers={"content-type": "text/plain", "content-disposition": 'attachment; filename="plain.txt"'}),
        raw(b"v", headers={"content-type": "video/mp4"}),
    )
    c = s.client(mode)
    f = resolve(c.tasks.download_file("job_1", "file_1"))
    assert f.data == b"\x01\x02\x03"
    assert (f.content_type, f.filename) == ("application/pdf", "résumé.pdf")
    data, content_type, filename = f
    assert data == b"\x01\x02\x03"
    assert resolve(c.tasks.download_file("job_1", "file_2")).filename == "plain.txt"
    mp4 = resolve(c.tasks.replay_mp4("job_1"))
    assert (mp4.filename, mp4.content_type) == (None, "video/mp4")
    assert [x.url.path for x in s.calls] == ["/jobs/job_1/files/file_1", "/jobs/job_1/files/file_2", "/jobs/job_1/replay.mp4"]


@pytest.mark.parametrize("mode", MODES)
def test_follows_a_redirect_as_fetch_does(mode: str) -> None:
    def first(r: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"location": "https://files.example/replay.mp4?sig=1"})

    s = scripted(first, raw(b"mp4", headers={"content-type": "video/mp4"}))
    assert resolve(s.client(mode).tasks.replay_mp4("job_1")).data == b"mp4"
    assert str(s.calls[1].url) == "https://files.example/replay.mp4?sig=1"
    # httpx drops the key on a redirect to another origin.
    assert "authorization" not in s.calls[1].headers


@pytest.mark.parametrize("mode", MODES)
def test_usage_and_request(mode: str) -> None:
    s = scripted(js({"totalUsd": 1}), js({"secret": "whsec"}), raw(b"", 204))
    c = s.client(mode)
    assert resolve(c.usage.get(days=7, from_="2026-01-01", to="2026-01-31")) == {"totalUsd": 1}
    assert dict(s.calls[0].url.params) == {"days": "7", "from": "2026-01-01", "to": "2026-01-31"}
    assert resolve(c.request("GET", "/org/webhook-secret")) == {"secret": "whsec"}
    assert resolve(c.request("delete", "/x")) is None
    assert s.calls[2].method == "DELETE"


def test_context_managers_close_their_own_client() -> None:
    with Pilotfish(api_key="k") as pf:
        inner = pf._http
    assert inner.is_closed
    mine = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200)))
    with Pilotfish(api_key="k", http_client=mine):
        pass
    assert not mine.is_closed

    async def go() -> httpx.AsyncClient:
        async with AsyncPilotfish(api_key="k") as apf:
            return apf._http

    assert asyncio.run(go()).is_closed


# ------------------------------------------------------------------------------------------------- sync/async parity

SYNC_RESOURCES = {"tasks": client_mod.Tasks, "batches": client_mod.Batches, "identities": client_mod.Identities, "saved_tasks": client_mod.SavedTasks, "schedules": client_mod.Schedules, "usage": client_mod.UsageApi, "connectors": client_mod.Connectors, "errands": client_mod.Errands}
ASYNC_RESOURCES = {"tasks": client_mod.AsyncTasks, "batches": client_mod.AsyncBatches, "identities": client_mod.AsyncIdentities, "saved_tasks": client_mod.AsyncSavedTasks, "schedules": client_mod.AsyncSchedules, "usage": client_mod.AsyncUsageApi, "connectors": client_mod.AsyncConnectors, "errands": client_mod.AsyncErrands}


def public(cls: type) -> Dict[str, inspect.Signature]:
    return {n: inspect.signature(f) for n, f in vars(cls).items() if callable(f) and not n.startswith("_")}


@pytest.mark.parametrize("name", list(SYNC_RESOURCES))
def test_the_async_client_has_the_same_methods_and_signatures(name: str) -> None:
    sync, asy = public(SYNC_RESOURCES[name]), public(ASYNC_RESOURCES[name])
    assert sorted(sync) == sorted(asy)
    for m in sync:
        assert [(p.name, p.kind, p.default) for p in sync[m].parameters.values()] == [(p.name, p.kind, p.default) for p in asy[m].parameters.values()], m
        is_gen = inspect.isgeneratorfunction(getattr(SYNC_RESOURCES[name], m))
        a = getattr(ASYNC_RESOURCES[name], m)
        assert inspect.isasyncgenfunction(a) if is_gen else inspect.iscoroutinefunction(a), m
    assert [n for n in vars(Pilotfish) if not n.startswith("_")] == [n for n in vars(AsyncPilotfish) if not n.startswith("_")]


# Every endpoint, with the answer it gets: the sync and async clients must send the very same requests.
ENDPOINTS: List[tuple] = [
    ("tasks", "create", ("t",), {"region": "us"}, job()),
    ("tasks", "get", ("job_1",), {}, job()),
    ("tasks", "list", (), {"status": "done", "limit": 2, "cursor": "c", "project": "p", "identity": "i"}, {"jobs": [], "nextCursor": None}),
    ("tasks", "events", ("job_1",), {"after": 4}, {"events": []}),
    ("tasks", "follow_up", ("job_1", "next"), {}, job()),
    ("tasks", "continue_", ("job_1",), {}, job()),
    ("tasks", "answer", ("job_1", "q", "no"), {}, {"ok": True}),
    ("tasks", "message", ("job_1", "hi"), {}, {"ok": True}),
    ("tasks", "cancel", ("job_1",), {}, {"ok": True}),
    ("tasks", "pause", ("job_1",), {}, {"ok": True, "control": "c"}),
    ("tasks", "resume", ("job_1",), {}, {"ok": True, "control": "c"}),
    ("tasks", "rerun", ("job_1",), {}, job()),
    ("tasks", "thread", ("job_1",), {}, {"threadId": "job_1", "jobs": [], "files": []}),
    ("tasks", "files", ("job_1",), {"offset": 1, "limit": 2}, {"files": [], "total": 0}),
    ("tasks", "frames", ("job_1",), {}, {"frames": []}),
    ("tasks", "delete_session", ("job_1",), {}, {"ok": True}),
    ("batches", "create", (["a", "b"],), {"name": "n"}, {"id": "bat_1"}),
    ("batches", "get", ("bat_1",), {}, {"id": "bat_1", "status": "done"}),
    ("batches", "list", (), {"status": "done", "limit": 1, "cursor": "c"}, {"batches": [], "nextCursor": None}),
    ("batches", "cancel", ("bat_1",), {}, {"id": "bat_1"}),
    ("identities", "create", ({"externalUserId": "u"},), {"label": "Ada"}, {"id": "idn_1"}),
    ("identities", "get", ("idn_1",), {}, {"id": "idn_1"}),
    ("identities", "list", (), {"external_user_id": "u", "q": "a", "limit": 3, "cursor": "c"}, {"identities": [], "nextCursor": None, "total": 0}),
    ("identities", "update", ("idn_1",), {"label": "B"}, {"id": "idn_1"}),
    ("identities", "delete", ("idn_1",), {}, {"ok": True}),
    ("identities", "usage", ("idn_1",), {"since": 1700000000000}, {}),
    ("identities", "add_credential", ("idn_1",), {"site": "example.com", "username": "u", "password": "p"}, {"credential": "cred_1"}),
    ("identities", "credentials", ("idn_1",), {}, {"credentials": []}),
    ("identities", "set_default_credential", ("idn_1", "cred_1"), {}, {"ok": True}),
    ("identities", "delete_credential", ("idn_1", "cred_1"), {}, {"ok": True}),
    ("identities", "login_link", ("idn_1", ["example.com"]), {"ttlMinutes": 30}, {"url": "u"}),
    ("saved_tasks", "list", (), {}, {"tasks": []}),
    ("saved_tasks", "create", (), {"name": "n", "task": "t", "options": {"startUrl": "https://a"}}, {"id": "st_1"}),
    ("saved_tasks", "update", ("st_1",), {"name": "m"}, {"id": "st_1"}),
    ("saved_tasks", "delete", ("st_1",), {}, {"ok": True}),
    ("saved_tasks", "run", ("st_1",), {"extraInstructions": "x"}, job()),
    ("schedules", "list", (), {}, {"schedules": []}),
    ("schedules", "create", (), {"savedTaskId": "st_1", "rule": {"repeat": "daily", "time": "09:00", "tz": "UTC"}}, {"savedTaskId": "st_1"}),
    ("schedules", "update", ("st_1",), {"paused": True}, {"savedTaskId": "st_1"}),
    ("schedules", "delete", ("st_1",), {}, {"ok": True}),
    ("usage", "get", (), {"days": 7}, {}),
    ("connectors", "repair_tool", ("my-site", "list_items"), {"message": "moved"}, {"session": {"id": "bs_1", "appUrl": "/connectors/sessions/bs_1"}}),
    ("connectors", "add_tool", ("my-site", "read one"), {"login": "cred_1"}, {"session": {"id": "bs_1", "appUrl": "/connectors/sessions/bs_1"}}),
    ("connectors", "start_builder_session", ("errand", "each morning"), {"site": "example.com"}, {"session": {"id": "bs_1", "appUrl": "/connectors/sessions/bs_1"}}),
    ("connectors", "get_builder_session", ("bs_1",), {"after": 2}, {**{"session": {"id": "bs_1", "appUrl": "/connectors/sessions/bs_1"}}, "messages": [], "next": 2}),
    ("connectors", "send_builder_message", ("bs_1", "why?"), {"channel": "side"}, {"session": {"id": "bs_1", "appUrl": "/connectors/sessions/bs_1"}}),
    ("connectors", "answer_builder_approval", ("bs_1", "ap_1", True), {}, {"session": {"id": "bs_1", "appUrl": "/connectors/sessions/bs_1"}}),
    ("connectors", "stop_builder_session", ("bs_1",), {}, {"session": {"id": "bs_1", "appUrl": "/connectors/sessions/bs_1"}}),
    ("connectors", "list_skills", (), {}, {"version": "1.abcd1234", "base": "1", "skills": []}),
    ("connectors", "get_skill", ("repair-tool",), {}, {"name": "repair-tool", "body": "# x"}),
]

EXPECTED = {
    ("tasks", "create"): ("POST", "/jobs", {"task": "t", "region": "us"}),
    ("tasks", "list"): ("GET", "/jobs?mine=1&status=done&limit=2&cursor=c&project=p&identity=i", None),
    ("tasks", "events"): ("GET", "/jobs/job_1/events?after=4", None),
    ("tasks", "delete_session"): ("DELETE", "/jobs/job_1/history", None),
    ("identities", "update"): ("PATCH", "/identities/idn_1", {"label": "B"}),
    ("identities", "usage"): ("GET", "/identities/idn_1/usage?since=1700000000000", None),
    ("identities", "set_default_credential"): ("PUT", "/identities/idn_1/credentials/cred_1/default", None),
    ("identities", "login_link"): ("POST", "/identities/idn_1/link", {"sites": ["example.com"], "ttlMinutes": 30}),
    ("saved_tasks", "update"): ("PUT", "/saved-tasks/st_1", {"name": "m"}),
    ("schedules", "update"): ("PUT", "/schedules/st_1", {"paused": True}),
    ("batches", "create"): ("POST", "/batches", {"tasks": ["a", "b"], "name": "n"}),
    ("batches", "cancel"): ("POST", "/batches/bat_1/cancel", None),
    ("connectors", "repair_tool"): ("POST", "/connectors/my-site/tools/list_items/repair", {"message": "moved"}),
    ("connectors", "add_tool"): ("POST", "/connectors/my-site/tools", {"login": "cred_1", "message": "read one"}),
    ("connectors", "start_builder_session"): ("POST", "/builder/sessions", {"site": "example.com", "kind": "errand", "message": "each morning"}),
    ("connectors", "get_builder_session"): ("GET", "/builder/sessions/bs_1?after=2", None),
    ("connectors", "send_builder_message"): ("POST", "/builder/sessions/bs_1/messages", {"text": "why?", "channel": "side"}),
    ("connectors", "answer_builder_approval"): ("POST", "/builder/sessions/bs_1/approvals/ap_1", {"yes": True}),
    ("connectors", "stop_builder_session"): ("POST", "/builder/sessions/bs_1/stop", {}),
    ("connectors", "list_skills"): ("GET", "/skills", None),
    ("connectors", "get_skill"): ("GET", "/skills/repair-tool", None),
}


@pytest.mark.parametrize("resource,method,args,kwargs,answer", ENDPOINTS, ids=[f"{e[0]}.{e[1]}" for e in ENDPOINTS])
def test_sync_and_async_send_the_same_request(resource: str, method: str, args: tuple, kwargs: dict, answer: Any) -> None:
    seen = []
    for mode in MODES:
        s = scripted(js(answer))
        resolve(getattr(getattr(s.client(mode), resource), method)(*args, **kwargs))
        c = s.calls[0]
        seen.append((c.method, c.url.raw_path.decode(), c.body))
    assert seen[0] == seen[1]
    if (resource, method) in EXPECTED:
        assert seen[0] == EXPECTED[(resource, method)]


@pytest.mark.parametrize("mode", MODES)
def test_sign_in_question_ways_read_from_a_task(mode: str) -> None:
    question = {"id": "q1", "kind": "live_view", "category": "login", "message": "Please sign in to food.example", "signIn": {"ways": ["phone_code", "password"], "providers": ["Google"], "opensOn": "phone_code", "pageWords": "Login"}}
    s = scripted(js(job(status="needs_input", question=question)))
    t = resolve(s.client(mode).tasks.get("job_1"))
    assert pilotfish.sign_in_of(t["question"]) == {"ways": ["phone_code", "password"], "providers": ["Google"], "opensOn": "phone_code", "pageWords": "Login", "unclear": False}
    assert pilotfish.SIGN_IN_WAYS == ("password", "phone_code", "email_code", "identifier_first", "passkey")


@pytest.mark.parametrize("mode", MODES)
def test_a_questions_reply_gives_the_answer_each_option_sends(mode: str) -> None:
    reply = {"where": "chat", "options": [{"label": "Allow", "answer": {"type": "yes"}}, {"label": "Don't allow", "answer": {"type": "no"}}]}
    s = scripted(js(job(status="needs_input", question={"id": "q1", "kind": "authorize_site", "message": "Allow shop.example?", "reply": reply})), js({"ok": True}))
    c = s.client(mode)
    t = resolve(c.tasks.get("job_1"))
    picked = next(o for o in t["question"]["reply"]["options"] if o["label"] == "Don't allow")
    resolve(c.tasks.answer("job_1", t["question"]["id"], picked["answer"]))
    assert s.calls[1].body == {"questionId": "q1", "answer": {"type": "no"}}
    # As the app, the server and the TypeScript SDK join them.
    assert pilotfish.fields_answer([{"label": "Dates "}, {"label": "Guests"}], ["4-6 Dec", ""]) == "1. Dates\n   Answer: 4-6 Dec\n2. Guests\n   Answer: (leave this blank)"


def test_sign_in_of_checks_the_field_as_the_typescript_sdk_does() -> None:
    q = lambda s: {"id": "q1", "category": "login", "signIn": s}  # noqa: E731
    assert pilotfish.sign_in_of(q({"ways": ["password", "magic_wand", "password"], "providers": ["Apple", ""], "opensOn": "phone_code", "asked": "password"})) == {"ways": ["password"], "providers": ["Apple"], "unclear": False}
    assert pilotfish.sign_in_of(q({"ways": ["passkey"], "providers": [], "opensOn": "passkey", "asked": "email_code"})) == {"ways": ["passkey"], "providers": [], "asked": "email_code", "unclear": False}
    assert pilotfish.sign_in_of(q({"ways": [], "providers": [], "pageWords": "Members area"})) == {"ways": [], "providers": [], "pageWords": "Members area", "unclear": True}
    # The page's own sign-in buttons, offered as answers when nothing else was read: strings only, each once.
    assert pilotfish.sign_in_of(q({"ways": [], "providers": [], "choices": ["Partner login", "Partner login", 3, " "]})) == {"ways": [], "providers": [], "choices": ["Partner login"], "unclear": True}
    # Saved provider accounts (only for a provider offered), the identifier given a step ago (only with a password), the person's own way.
    accounts = [{"provider": "Google", "account": "a•••@example.com"}, {"provider": "Apple", "account": "x"}, {"provider": 3}]
    assert pilotfish.sign_in_of(q({"ways": ["password"], "providers": ["Google"], "accounts": accounts, "identifier": "a•••@example.com", "byPerson": True})) == {"ways": ["password"], "providers": ["Google"], "accounts": [{"provider": "Google", "account": "a•••@example.com"}], "identifier": "a•••@example.com", "byPerson": True, "unclear": False}
    assert pilotfish.sign_in_of(q({"ways": ["phone_code"], "providers": [], "identifier": "a•••@example.com", "byPerson": "yes"})) == {"ways": ["phone_code"], "providers": [], "unclear": False}
    assert pilotfish.sign_in_of(q("password")) is None
    assert pilotfish.sign_in_of({"id": "q2", "category": "captcha", "signIn": {"ways": ["password"], "providers": []}}) is None
    assert pilotfish.sign_in_of(None) is None


def call_view(**o: Any) -> Dict[str, Any]:
    return {"id": "job_c", "status": "queued", "connector": "reddit", "tool": "list_top_posts", "version": 1, "dryRun": False, "ok": None, "costUsd": 0, "createdAt": 1, "finishedAt": None, "appUrl": "https://app/tasks/job_c", **o}


@pytest.mark.parametrize("mode", MODES)
def test_connectors_list_call_and_run_to_the_end_or_a_question(mode: str) -> None:
    s = scripted(
        js({"connectors": [{"id": "con_1", "slug": "reddit", "site": "reddit.com", "tools": 5}]}),
        js({"connector": "reddit", "tools": [{"name": "list_top_posts", "effect": "read"}]}),
        js({"id": "con_1", "slug": "reddit", "toolList": []}),
        js({**call_view(), "answerUrl": "https://api/a/job_c?t=x"}, 202),
        js(call_view(status="running")),
        js(call_view(status="done", ok=True, data={"posts": []})),
    )
    c = s.client(mode)
    assert [x["slug"] for x in resolve(c.connectors.list())] == ["reddit"]
    assert resolve(c.connectors.tools("reddit"))[0]["name"] == "list_top_posts"
    assert resolve(c.connectors.get("reddit"))["toolList"] == []
    done = resolve(c.connectors.run("reddit", "list_top_posts", {"community": "rentals"}, dryRun=False, poll_interval=0))
    assert done["ok"] is True and done["data"] == {"posts": []}
    assert done["answerUrl"] == "https://api/a/job_c?t=x"
    assert s.calls[3].method == "POST" and s.calls[3].url.path == "/connectors/reddit/tools/list_top_posts/calls"
    assert s.calls[3].body == {"dryRun": False, "input": {"community": "rentals"}}
    assert s.calls[4].url.path == "/connectors/calls/job_c"
    q = scripted(js(call_view(), 202), js(call_view(status="needs_input", question={"id": "q1", "kind": "login", "message": "Sign in"})))
    assert resolve(q.client(mode).connectors.run("reddit", "create_post", {"community": "x", "title": "y"}, poll_interval=0))["question"]["id"] == "q1"
    slow = scripted(js(call_view(), 202))
    assert isinstance(raises(lambda: slow.client(mode).connectors.run("reddit", "list_top_posts", timeout=0)), WaitTimeoutError)
    one = scripted(js(call_view(status="failed", ok=False, cause="access", code="signed_out")))
    assert resolve(one.client(mode).connectors.get_call("job_c"))["cause"] == "access"


def run_view(**o: Any) -> Dict[str, Any]:
    return {"id": "erun_1", "errandId": "err_1", "errand": "Top note", "version": 1, "state": "running", "source": "sdk_python", "dryRun": False, "input": {}, "steps": [], "costUsd": 0, "startedAt": 1, "updatedAt": 1, "endedAt": None, "appUrl": "https://app/errands/err_1?run=erun_1", **o}


@pytest.mark.parametrize("mode", MODES)
def test_errands_made_run_answered_and_scheduled(mode: str) -> None:
    errand = {"id": "err_1", "name": "Top note", "version": 1, "steps": [], "tools": [], "inputs": {}, "webhookUrl": None, "runs": 0, "lastRunAt": None, "schedule": None}
    spec = {"steps": [{"id": "top", "tool": "reddit/list_top_posts", "input": {"community": "{{input.c}}"}}]}
    s = scripted(
        js(errand, 201),
        js({**errand, "version": 2}),
        js({"errands": [errand]}),
        js(run_view(), 202),
        js(run_view()),
        js(run_view(state="done", output={"posts": []}, endedAt=2)),
        js({"runs": [run_view(state="done")], "nextBefore": 1}),
    )
    c = s.client(mode)
    assert resolve(c.errands.create(name="Top note", spec=spec))["id"] == "err_1"
    assert s.calls[0].body == {"name": "Top note", "spec": spec}
    assert resolve(c.errands.update("err_1", webhookUrl=None))["version"] == 2
    assert (s.calls[1].method, s.calls[1].url.path, s.calls[1].body) == ("PUT", "/errands/err_1", {"webhookUrl": None})
    assert [e["id"] for e in resolve(c.errands.list())] == ["err_1"]
    done = resolve(c.errands.run("err_1", {"c": "rentals"}, dryRun=True, poll_interval=0))
    assert done["state"] == "done" and done["output"] == {"posts": []}
    assert (s.calls[3].method, s.calls[3].url.path, s.calls[3].body) == ("POST", "/errands/err_1/runs", {"dryRun": True, "input": {"c": "rentals"}})
    assert s.calls[4].url.path == "/errands/runs/erun_1"
    page = resolve(c.errands.runs("err_1", limit=1))
    assert page["nextBefore"] == 1 and s.calls[6].url.params.get("limit") == "1"

    # A run that waits on a yes comes back with what it waits for; approve answers it; a time limit raises.
    wait = {"kind": "approval", "step": "post", "index": 1, "tool": "reddit/create_post", "site": "reddit.com", "input": {"title": "Hi"}, "since": 1}
    w = scripted(js(run_view(), 202), js(run_view(state="waiting", wait=wait)), js(run_view(state="done")))
    assert resolve(w.client(mode).errands.run("err_1", poll_interval=0))["wait"] == wait
    assert resolve(w.client(mode).errands.approve("erun_1", "post"))["state"] == "done"
    assert (w.calls[2].url.path, w.calls[2].body) == ("/errands/runs/erun_1/approve", {"step": "post"})
    slow = scripted(js(run_view(), 202))
    assert isinstance(raises(lambda: slow.client(mode).errands.run("err_1", timeout=0)), WaitTimeoutError)

    # Schedules: set with each run's input; refused while not ready (409 with what to settle).
    rule = {"repeat": "daily", "time": "09:00", "tz": "Asia/Kolkata"}
    sc = scripted(
        js({"rule": rule, "describe": "Daily at 09:00", "paused": False, "nextRunAt": 5, "input": {"c": "rentals"}, "warnings": []}, 201),
        js({"error": "settle these first", "code": "not_ready", "blockers": [{"kind": "sign_in", "site": "reddit.com", "text": "Sign in"}]}, 409),
    )
    assert resolve(sc.client(mode).errands.set_schedule("err_1", rule=rule, input={"c": "rentals"}))["describe"] == "Daily at 09:00"
    assert (sc.calls[0].method, sc.calls[0].url.path, sc.calls[0].body) == ("PUT", "/errands/err_1/schedule", {"rule": rule, "input": {"c": "rentals"}})
    refused = raises(lambda: sc.client(mode).errands.set_schedule("err_1", rule=rule))
    assert isinstance(refused, ConflictError) and refused.code == "not_ready"
