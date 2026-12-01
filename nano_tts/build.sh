#!/usr/bin/env bash
set -euo pipefail
python -m pip install --upgrade pip setuptools wheel
python -m pip install "numpy==1.25.2"
python -m pip install --no-build-isolation -r nano_tts/requirements.txt
