# Model Profiles, Quota Fallbacks & AI Gateways

Model lifecycles move rapidly; hardcoding model IDs in application code causes brittle lock-in. `frontier-harness` keeps all model definitions, capability rankings, pricing factors, and quota fallback rules in declarative JSON profiles under `profiles/`.

## Built-In Profiles

1. **`frontier-2026-12`** (Default)
   - Curated 3-vendor subscription CLI portfolio:
     - **Anthropic (`claude`)**: Architect (`claude-opus-5-5`), Hard Architecture (`claude-fable-5-2`), Fast PoLL Judge (`claude-haiku-5-5`)
     - **Google (`agy` / `gemini`)**: Primary Editor (`gemini-4-neon-high`), Fast Editor & Parallel Researcher (`gemini-4-hydrogen-high`), Hardened Boundary (`gemini-4-argon`)
     - **OpenAI (`codex`)**: Read-Only Complementary Triage Reviewer & PoLL Judge
   - `forbidPaidApiKeys: true`
   - Automatic quota resilience:
     - `< 80%` (`normal`): Standard cross-vendor rotation
     - `80–94%` (`economy`): Shifts Anthropic cross-reviews to OpenAI (`reviewer-openai`) and disables `architect-hard` while maintaining cross-vendor independence
     - `>= 95%` (`fallback`): Preserves primary quota by routing remaining work to secondary seats

2. **`minimal-single`**
   - Step-2 rollout baseline: a single frontier model with prompt-cache continuity and `low`/`medium`/`high` effort tuning.
   - Use `fh eval --suite examples/eval-20-tasks.json` to verify that your multi-model profile actually outperforms this baseline before expanding complexity.

3. **`gateway-openai-compat`**
   - Opt-in template for teams using **LiteLLM**, **Portkey**, **OpenRouter**, **Ollama**, or **vLLM**.
   - Requires explicitly setting `"forbidPaidApiKeys": false` in `.frontier-harness.json` and supplying `endpoint.baseUrl` + `endpoint.apiKeyEnv`.

## Customizing Seats in `.frontier-harness.json`

Override individual seats or plug in custom local CLIs without forking a profile:

```json
{
  "profile": "frontier-2026-12",
  "seatOverrides": {
    "editor": {
      "adapter": "command",
      "model": "local-qwen-coder",
      "customCommand": {
        "command": "my-agent-cli",
        "args": ["--model", "{model}", "--cwd", "{cwd}"],
        "stdinPrompt": true
      }
    }
  }
}
```
