# Bot.Mind: Opas and Opes — zero-budget training prototype

**Current status:** Training scripts and automated backend tests exist. Neither model has been fine-tuned, benchmarked, or deployed. The live chat requires a separate inference server; it will not produce scripted fallback responses.

## Two model tiers

| Tier | Base model | Goal |
|---|---|---|
| Opas | Qwen2.5-0.5B-Instruct | Fast, lightweight chat (Haiku-inspired product tier, not equivalent capability) |
| Opes | Qwen2.5-1.5B-Instruct | More detailed chat (Sonnet-inspired product tier, not equivalent capability) |

Both tiers use the same initial original Poppy roleplay dataset and independent LoRA adapters. Ten examples are only enough to smoke-test fine-tuning. Expand and validate the dataset before evaluating conversational quality.

## Training on free Colab (when GPU access is available)

Open a Google Colab notebook. Paste the contents of `training/train_colab.py` into a cell and run. It defaults to **Opas**. For **Opes**, change `default="opas"` to `default="opes"` in the notebook script before running. Upload `training/poppy_examples.jsonl` when prompted. Save the resulting adapter ZIP for each tier.

The adapter is **not a standalone model**. Each adapter must be loaded with its matching Qwen base model in an inference server that implements an OpenAI-compatible streaming `/chat/completions` endpoint. The Bot.Mind Render backend uses `AI_BASE_URL` to reach that server. Set `OPAS_MODEL` and `OPES_MODEL` to the model identifiers exposed by the server. `AI_API_KEY` is optional if your own inference server doesn't require authentication; protect any publicly accessible inference server.

**Do not set up billing.** Free Colab sessions are limited, can disconnect, and cannot guarantee 24/7 hosting. Render free hosting cannot reliably run these models as an inference service.

## Testing

Run `node --check server.js`, `node --test tests/*.test.js`, and `python -m py_compile training/train_colab.py`. GitHub Actions runs these checks on pushes. The backend tests use a mock inference server and **do not prove that a trained model works**. Model training and inference must be evaluated separately.

Never commit secrets, private chat histories, or downloaded model weights to GitHub.
