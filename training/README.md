# Bot.Mind: zero-budget model training starter

This is a **prototype**, not a deployed self-hosted AI. The website's Node.js backend already exists; its currently configured hosted inference requires an API key. No trained model is currently running on Render.

## Train a small model
1. Open a free Google Colab notebook with a GPU runtime **if available**.
2. Copy the contents of `train_colab.py` into a Colab code cell.
3. Run it and upload `poppy_examples.jsonl` when prompted.
4. Download the generated `botmind-poppy-adapter.zip` file.

The script fine-tunes **Qwen2.5-0.5B-Instruct** with LoRA. Ten examples are only enough to test the pipeline, **not** to produce a convincing character AI. Expand the dataset with original, varied dialogue and evaluate results before deployment. Training an entire foundation model from scratch for free is not realistic.

## Serving and costs
The LoRA adapter is **not a standalone inference service**. It needs the original base model, compatible inference software, and sufficient RAM/compute. Render's free web instance is not an appropriate always-on host for this model. Free Colab runtimes disconnect and cannot guarantee continuous availability. A future backend integration can call a user-operated inference server when one is available; until then the site should clearly report that AI is not configured, rather than use scripted replies.

No paid services or billing steps are required by these training files. Never commit tokens, credentials, or private chat histories to GitHub. Avoid using real users' private conversations as training data without consent.
