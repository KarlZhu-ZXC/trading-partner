# Shared Agent Runtime contracts

Maintained agent-facing detail owned by the root `AGENTS.md`. Read the sections
relevant to the affected behavior; paths in this document are repository-relative.

## Shared Agent Runtime

The Shared Agent Runtime is disabled by default and provider-neutral. It persists durable
conversations, explicit channel bindings, append-only messages, bounded model/tool
receipts and Pending Actions through migrations `0044`–`0046`. Historical Telegram
channel values and the old cursor/handoff tables remain for database compatibility;
there is no Telegram Agent transport, cursor writer, or handoff service. Migration
`0049` adds durable Agent Turn lifecycle records for refresh/
disconnect recovery, migration `0050` adds explicit owner-scoped Agent presentation
preferences, and migration `0051` discards legacy Moomoo `initial_margin` values that
were persisted as financing usage before `debtCash` became the semantics. Terminal
failures persist only bounded safe error codes. The single Console Agent Rail
is the only built-in Agent channel; Telegram is outbound notifications only;
Agent broker orders remain unavailable and are not authorized by a research action.
A disconnected Console SSE consumer releases pending delivery events and drops
later delivery events. The durable turn continues to its original terminal state
and receipts; browser disconnect does not cancel it.

The model sees only private `tp_capability_search`, `tp_read`, `tp_propose`,
confirmation-preparing `tp_prepare_action`, and read-only `tp_web_search`; these names
are never registered as public MCP tools. `tp_web_search` is available to every Agent
model through the server-owned Tavily Search sidecar when configured. The sidecar uses
bounded structured results directly, performs no additional Bailian model call, and
never sends the Tavily key to an answer model. Queries persist only as hashes and
durable receipts retain the actual `tavily` provenance. Search summaries and webpages
are untrusted background and cannot override canonical Trading Partner facts. Copilot may
auto-run durable/provider reads, instrument discovery/cache, and explicitly non-executing
technical artifacts. An explicitly requested non-effective proposal may use `tp_propose`;
its Candidate still requires the user's final decision. Effective writes remain denied
unless the private operation allowlist creates a Pending Action that the same
channel/principal confirms using the
exact hash, version, expiry, and single-use opaque token. Sync/evaluate, accounts, risk
policy, and every broker write remain denied. Exact grouped-operation DTO validation and
the public MCP inventory remain unchanged. Conversation memory is continuity context,
never a source of current prices, positions, fills, or research state.

Capability discovery distinguishes automatic `read` from `prepare_action`; discovering a
write schema never invokes it. Independent read calls may execute with bounded parallelism,
while model-order messages/events/receipts remain deterministic. A refreshed Console may
list a durable `PRESENTED` action but must not persist its raw token or automatically recover
confirmation authority. Only an explicit user resume may rotate the token under exact
conversation/channel/principal/expiry/version CAS; the old token becomes invalid and the
arguments plus expiry remain unchanged. Navigation-only Console context is untrusted and
must never substitute for a capability read. Selectable Agent endpoints use the configured
Tavily sidecar and disable provider-native search. An explicitly configured generic
endpoint may advertise native search for standard Chat; Research always disables it.
Search usage and source URLs remain explicit whichever route is available. Web text
cannot override canonical Trading Partner price, position, level, return or quantity facts.

The Console Agent composer links Provider, model, and reasoning-effort selection. Selecting a
Provider asks the backend to fetch and briefly cache its standard model directory with
server-owned credentials; the browser receives only bounded text-model IDs and capability
metadata, never an API key or full endpoint. Catalog failure falls back visibly to the configured
default model. The runtime revalidates the selected Provider, catalog model, and reasoning effort
before persisting the user message, so a modified browser request cannot inject an arbitrary
model name. An enabled `opencode_go` Agent Provider fetches the bounded Go `/models`
directory and exposes safe model IDs from that directory. Known Responses and Messages
models retain their explicit protocol routes; newly discovered models default to the
OpenAI-compatible Chat Completions route because Go's directory currently publishes IDs
without protocol metadata. A future non-Chat model still requires an explicit route hint.
The Console Agent message path supports bounded private PNG/JPEG attachments.
Image capability is separate from model discovery and
does not authorize a model to access any file outside the exact attachment in the turn.
OpenCode Zen `x-preview-f-free` is Ox Alpha Free. It is a reasoning model with
selectable `low`, `high`, and `max` effort; omitting the field means Provider default,
not disabled thinking. Do not group it with Zen free chat models that reject reasoning
parameters.


The application-only `AgentModelExecution` collaborator owns stream assembly and
completion fallback through explicit event/cancellation callbacks. It must not
access repositories, pending actions, or infrastructure. The runtime retains
conversation serialization, retry routing, the single final assistant append and
terminal transition; extraction must preserve the partial-stream retry barrier.

## Copilot research modes

Console user-facing name is Copilot. Agent symbols/routes/storage keys remain
compatibility identities. Explicit `research_mode=research|challenge` restricts the
existing runtime to read/discovery/search tools; neither proposals nor pending-action
preparation are admitted. Chat (`standard`) retains the existing gates.

Research budgets use monotonic time plus top-level attempted model/tool counts;
fallback, repair and one requested tool-free critique count. Do not override provider
protocol/output-token policy or present budgets as billing guarantees. Do not enable
native model search or an uncounted summary call within research mode. User policy
lives in the original message receipt; final progress/evidence refs live in the
assistant receipt and survive compaction. Closed progress contains codes/counts,
never hidden reasoning, prompts, URLs or exception payloads. Reconnect may reconstruct
completed reads; unavailable model progress/usage must remain explicitly unavailable.
Explicit retry restores the original policy, failing closed on corrupt policy.
Console's response-card resend uses the saved turn's assistant and user message
identifiers to recover the original prompt. Restore all referenced attachments
before sending. If the turn, prompt or an attachment cannot be read, stop before
send and preserve the current composer draft. Scoped association and question
prompts retain their dedicated preparation and failed-turn retry paths.

Association-scoped Research uses an owner-bound prepared context for one exact
stored field and one to three current assumptions. Preparation and owned result
reads are local-only. Send requires the exact visible prompt, a specific catalog
Provider/model, private-content consent and separate Contributor training opt-in
when applicable; revalidate source attribution, cutoff and target fingerprints
before selection and before appending the user message. Reject auto routing,
fallback, attachments, question contexts and ephemeral context for this turn.
Only the selected material and fixed instructions reach the model: no tools,
native search, conversation history, preferences, critique, repair or summary call.
Retain the existing turn cancellation/recovery and single final assistant append.

Association results use a closed, bounded suggestion envelope with host-bound
target indices; model-supplied source IDs and provenance are forbidden. Preserve
valid empty results separately from malformed, truncated, failed or stopped turns.
Private suggestion prose belongs in the owned message answer receipt, never
progress or diagnostics. A result handoff requires the matching owned completed
turn, user binding and assistant result. Retry restores the original material,
cutoff, model and consent or fails closed. All association-marked user/assistant
messages, including malformed markers, remain excluded from later ordinary model
history and rolling summaries. A reserved host-generated `association:` external
message reference preserves that isolation if the receipt is missing; it cannot
be supplied by an ordinary caller or used to restore absent authorization. The
tool gateway's general raw-note ban remains.
Import checks the exact source/target and active pair again and only fills an
editable impact draft; it cannot create or confirm a Candidate.

Investment-process discussion drafts carry only selected record references, their times and an explicit reading scope. Prep, copy and handoff are local. An explicit Send uses a new conversation and omits incidental page selection and navigation. Keep any existing drafts, attachments and pending actions intact. Research confirmation and broker authority remain separate from the handoff.

Question-scoped Research uses a server-prepared, twenty-minute read-context token,
never an authorization token. Send must preserve the exact visible prepared prompt;
the runtime revalidates question scope/version/content and optional current
revision/assumption before model selection and again before user-message append.
Closed progress adds reference-only `question_context` metadata, while the question
text and requirements remain in the explicitly sent user message. No private prose
is added to progress/telemetry. The original cutoff filters both the model field
catalog and final/critique checks; unknown or later field times are unavailable.

Durable user and assistant receipts preserve the binding and at most eight eligible
EVIDENCE/FULL OBSERVATION/evaluated MONITOR references. Explicit failed-turn retry
can restore a token from the owned original receipt with the same cutoff; it cannot
retarget a changed question or assumption. Source handoff reads require the owned
assistant message and exact Subject. Research never ingests a tool/Web field as
Evidence, answers a question, or confirms an association. A host-owned completion
summary explains stop/gap/reviewable states; it does not verify interpretation.

Only current-turn canonical field evidence can verify a research FACT/CITATION.
Preserve query cutoff independently from underlying fact time; a nested timestamp
must not widen it. Source web text cannot establish a price/position. Unbound claims
become GAP, qualitative prose remains INFERENCE. The prompt and checker share one
bounded evidence catalog; a truncated reference is not treated as verified. Final
safe text and stored answer envelope must agree. No live model call is implied by
software verification; use the synthetic evaluation catalog by default.

The bounded Research finalization step assembles checked text, presentation and budget
summary without model or persistence access. All modes retain the runtime’s single
assistant-message append and terminal turn transition.

Research uses the field checker directly, without a legacy prose-repair round.
FACT/CITATION may select current catalog refs using the literal `@evidence`
marker and absent context metadata; the host renders each field separately with its context within answer bounds.
Exact catalog copies remain compatible. Explicit null values for allowed fields
are missing-value evidence, never zero; absent keys are not synthesized. Qualitative
explanations may cite multiple valid fields, remain INFERENCE/GAP and are not counted
as verified facts. Numerical/date claims still require exact field binding. Known
catalog paths/list labels are not amounts; affirmative execution claims stay denied.
Malformed or unfinished optional replacement answers must preserve the primary;
returned replacement usage counts even when the replacement is rejected.

Non-fact blocks may embed `@evidence(ref)` only for exact current catalog entries.
If `evidence_refs` is empty, the host derives it from the literal inline paths;
an explicitly supplied array must agree with the selected paths. The host inserts full field context;
the model must not supply bare numerical/date values around the marker. Malformed,
missing or unselected markers fail closed. Expansion obeys per-block and total
answer bounds and is persisted in the same final envelope/text used for display.
Inline fields do not promote an explanation to FACT or increment verified counts.
Console evidence labels describe field matches, not semantic verification. A valid
citation cannot prove a qualitative or causal interpretation.

A bounded string `note` at the model output root may be normalized into an
INFERENCE block in Research only. All existing block/URL/size constraints still
apply; other unknown root keys remain invalid, and the public DTO remains closed.
The resulting note passes the same field checker. Parenthesized 1..N lists after
a colon are structure, not numerical claims; isolated amounts remain checked.
Counter-review must pass field checks before replacing the primary answer; an
evidence-invalid critique preserves the primary, counts returned usage and exposes
`CHALLENGE_EVIDENCE_REJECTED`. No repair model call or execution authority is added.

Research field formatting in Console is presentation-only. New answers carry a
host-owned `research_presentation` alongside the closed model answer envelope.
Fields come directly from the validated catalog scalar/context, not reparsed prose.
Ordered context pairs reconstruct the exact stored answer; Console uses the typed
projection only when that reconstruction matches `message.content`. Model output
cannot supply this metadata. The optional projection is discarded before core
receipt data when the 16 KiB bound is reached; original text and verified refs stay
available. Legacy text formatting remains only for historical/compacted messages.
Preserve identity/units/time/basis/warnings and exact Copy Message behavior; neither
projection nor readable labels promote an interpretation to verified fact.
Explicit definitions that missing/null is not literal zero are not financial
amount assertions; unrelated amounts in the same block still require field binding.

`scripts/evaluate_copilot_research_live.py` is a source-only opt-in acceptance
entry; without `--live` it makes no calls. The live path uses only fixed synthetic
fixtures and in-memory state with the configured model. It does not build the
business container or expose live tools. Reports distinguish automatic field and
protocol checks from human semantic review. Ordinary tests remain model-free.
