# Cradle's Business agent door

Cradle uses Base's agent door at `/mcp` for signed Business credentials.
Clients can discover its authorization server and scopes at
`/.well-known/oauth-protected-resource/mcp`. Owners can open `/agents` to view
policy, approvals and activity, and to pause agent calls.

The Business signs pairing updates, policy envelopes and decision-feed
requests. Cradle checks the installation's owner-claim trust and resolves each
signed sponsor against the current Cradle operator and native authorization.
Policy, consent revocation, agent revocation and Pause apply to the next call.
Detaching the installation stops Business calls and the decision feed.

The tool catalogue in `agent-surface.json` covers authorized record and schema
reads, view and form reads, Launch and operations reads, and preparation of
private views. A private-view write uses Cradle's native version and authority
checks and records the agent and sponsor. Record mutation, schema adoption and
provider effects remain on their native Cradle routes.

Existing Cradle-issued opaque keys still use the native MCP protocol at
`/mcp` and retain their original scopes and tool names. A proposing key can
prepare or withdraw a proposal for its assigned base and can read only the
schema the issuing owner is currently allowed to read.

The runtime sources come from Base commit
`d870afbf1a3165e3f2850542a3de78f464611519`. The pinned rer 0.2.152 verifier
starts a fresh hosted build and exercises the signed owner claim, the Business
pairing and policy routes, the native tools, the decision feed and detachment.
