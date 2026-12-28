# CodeBridge engineering profile

Use this opt-in profile only after the installed gateway accepts the profile query. Verify the authenticated MCP connection in your client and refresh its cached tool list.

    node scripts/client-config.js https://kmjtechno.com/mcp --profile engineering --format cursor-json

Replace cursor-json with the supported format printed by the CLI for your host. Use the same HTTPS endpoint with the X-MCP-Toolsets header set to engineering on clients that preserve custom headers. Choose just one selector. Generated examples contain no credentials. Use the host's OAuth flow and remove the connection and revoke the grant when access should end.

| Profile                | Discovery                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------- |
| core                   | 16 common repository, editing and test tools                                          |
| engineering            | core plus fast_read_batch, hyperspeed_plan, multi_chat_sync and skill_recommendations |
| github, autopilot, ops | Specialist catalogs for authorized tasks                                              |
| Bare endpoint          | Compatibility catalog                                                                 |

Check tools/list on the chosen client. If the engineering list differs from 20, check the server version, supported device capabilities, client cache and profile forwarding. A 404 on a query suggests an older gateway. Profile selection limits discovery. Device, tenant, action and owner permissions still apply. A host may require explicit selection before it exposes any connector to its model.

The local prompt fixtures evaluate advisory selection, including Hindi, Roman Hindi and unrelated requests. They do not demonstrate automatic invocation in a third-party chat. Measure that separately per client with fresh sessions, a disabled-connector control and opt-out checks. Never send private prompts, project content or credentials to a test provider.
