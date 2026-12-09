# 360 Tour

![CI](https://github.com/justfilips/360Tour/actions/workflows/ci.yml/badge.svg)

## Setup

Install [Hugin](https://hugin.sourceforge.io) and make sure its `bin` folder is on your PATH.

```
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
```

## Run

```
.venv\Scripts\python dev.py
```

Needs [ngrok](https://ngrok.com/download). Open the printed link on your phone.
