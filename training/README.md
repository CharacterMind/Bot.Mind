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

## Zero-cost inference architecture under consideration

The preferred no-billing option is **browser-local inference** using Transformers.js and a compatible quantized ONNX model. The Node backend remains responsible for routing, characters, and future persistent storage; the user's device executes AI inference. This requires CPU/GPU, RAM, model downloads, and a supported browser. No option eliminates computation entirely.

**Not yet implemented or verified:** browser-local inference, trained Opas/Opes weights, model quality, and real-world device performance. Do not label the models as trained or the AI as online until tested. A trained PyTorch LoRA adapter cannot be loaded directly into Transformers.js: merge or convert to compatible ONNX and quantize first, then verify model availability and tokenizer compatibility. The current site reports unavailable when its inference endpoint is not configured; it does not generate scripted replies.

Potential development sequence:
1. Test an existing small quantized ONNX instruct model in a separate browser demo, with CPU/WASM fallback.
2. Benchmark load time, RAM, generation speed, and browser compatibility on mobile.
3. Fine-tune Opas and Opes only when a free GPU runtime is actually available.
4. Convert each trained model to browser-compatible weights and integrate with the chat UI.
5. Keep accurate token counts from the tokenizer, and display unavailable when exact counts cannot be measured.

Never promise unlimited, 24/7, or zero-compute AI.

## Browser-local prototype (implemented in index.html)

The chat UI now attempts to download and run `onnx-community/Qwen2.5-0.5B-Instruct` (Opas) or `onnx-community/Qwen2.5-1.5B-Instruct` (Opes) through Transformers.js on WASM with q4 weights. These are **unmodified pretrained models**, not the custom-trained adapters above. The first download is very large (Opas q4 ~786 MB, Opes q4 ~1.79 GB) and mobile memory limitations may prevent successful loading. No paid inference API is used by this browser path. The server's existing optional self-hosted API remains available for future use.

This implementation has not been verified by an end-to-end browser generation test. The automated repository tests validate server behavior and browser JavaScript syntax only; they do not download model weights or verify generation quality. If a model fails to load, the UI displays a clear error and never fabricates a reply.

## Distinct conversational training datasets (November 2026)

- `training/opas_examples.jsonl`: 16 original concise examples for fast, direct, friendly responses.
- `training/opes_examples.jsonl`: 16 original longer examples emphasizing clarity, explanation, context, and uncertainty.

These are **tiny demonstration datasets**, not enough to create Claude-level capabilities. They are not Claude outputs and do not reproduce proprietary weights. The browser still uses unmodified Qwen ONNX weights until trained adapters are actually produced, merged, exported, and tested. Training may require temporary free GPU/CPU resources; phone-only inference does not mean phone-only fine-tuning is practical.

The Colab script's `--tier` option selects the base model and instructions. When running in a notebook, set the default tier in the script to `opes` for the larger model and upload the corresponding dataset. Verify dataset quality and evaluate with unseen examples before calling a model trained or production-ready.

## Google sign-in setup (not yet activated)

The website now includes a Google Identity Services sign-in button, a server endpoint that verifies Google's ID token, and HttpOnly session cookies. To activate, create a **Web application OAuth client** in Google Cloud, add the exact deployed site origin to Authorized JavaScript origins, and configure the Render environment variable `GOOGLE_CLIENT_ID` with the resulting public client ID. Do not put a Google client secret in the frontend.

**Current limitations:** Accounts and login sessions are held in server memory only; restarting Render logs everyone out. Saved characters and conversations remain browser-local, not synchronized to a Google account. This is an authentication prototype, not a finished persistent account system. Test Google sign-in on the actual domain before describing it as operational.
