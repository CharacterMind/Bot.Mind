# Bot.Mind free Colab starter: run in a Google Colab GPU runtime (when available).
# This fine-tunes an EXISTING open model; it does not train a foundation model from scratch.
# Free Colab GPU access is limited and not guaranteed.
import subprocess, sys
subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "transformers>=4.45,<5", "datasets>=3,<5", "peft>=0.13,<1", "accelerate>=1,<2", "safetensors"])

import json, os, torch, shutil
from google.colab import files
from datasets import Dataset
from transformers import AutoTokenizer, AutoModelForCausalLM, Trainer, TrainingArguments, DataCollatorForLanguageModeling
from peft import LoraConfig, get_peft_model

import argparse
parser=argparse.ArgumentParser()
parser.add_argument("--tier",choices=["opas","opes"],default="opas")
args_cli,_=parser.parse_known_args()
TIER=args_cli.tier
MODEL = "Qwen/Qwen2.5-0.5B-Instruct" if TIER=="opas" else "Qwen/Qwen2.5-1.5B-Instruct"
print("Training tier:",TIER,"Base:",MODEL)
print("Upload training/opas_examples.jsonl or training/opes_examples.jsonl matching the chosen tier.")
uploaded = files.upload()
filename = next(iter(uploaded))
rows = [json.loads(line) for line in uploaded[filename].decode("utf-8").splitlines() if line.strip()]
assert all(isinstance(r.get("user"), str) and isinstance(r.get("assistant"), str) for r in rows)
assert len(rows) >= 10, "Add more examples first"
tokenizer = AutoTokenizer.from_pretrained(MODEL)
if tokenizer.pad_token is None: tokenizer.pad_token = tokenizer.eos_token
system = ("You are Opas: reply quickly, naturally, clearly, and concisely. Stay in character when roleplaying; never invent memories." if TIER=="opas" else "You are Opes: reply thoughtfully with nuance and clear reasoning, staying in character when roleplaying; never invent memories.")
def encode(row):
    messages = [{"role":"system","content":system},{"role":"user","content":row["user"]},{"role":"assistant","content":row["assistant"]}]
    text = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=False)
    return tokenizer(text, truncation=True, max_length=512)
ds = Dataset.from_list(rows).map(encode, remove_columns=["user","assistant"])
model = AutoModelForCausalLM.from_pretrained(MODEL, torch_dtype=torch.float16 if torch.cuda.is_available() else torch.float32)
model = get_peft_model(model, LoraConfig(r=8,lora_alpha=16,lora_dropout=0.05,target_modules=["q_proj","v_proj"],task_type="CAUSAL_LM"))
args = TrainingArguments(output_dir="/content/botmind-"+TIER,num_train_epochs=3,per_device_train_batch_size=1,gradient_accumulation_steps=4,learning_rate=1e-4,save_strategy="epoch",logging_steps=1,report_to="none",fp16=torch.cuda.is_available(),remove_unused_columns=False)
trainer = Trainer(model=model,args=args,train_dataset=ds,data_collator=DataCollatorForLanguageModeling(tokenizer=tokenizer,mlm=False))
trainer.train()
model.save_pretrained("/content/botmind-"+TIER+"-adapter")
tokenizer.save_pretrained("/content/botmind-"+TIER+"-adapter")
shutil.make_archive("/content/botmind-"+TIER+"-adapter", "zip", "/content", "botmind-"+TIER+"-adapter")
files.download("/content/botmind-"+TIER+"-adapter.zip")
