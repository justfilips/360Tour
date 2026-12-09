import json
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.request

import uvicorn

PORT = 8000


def print_phone_url(tunnel):
    while tunnel.poll() is None:
        time.sleep(0.5)
        try:
            with urllib.request.urlopen("http://127.0.0.1:4040/api/tunnels") as response:
                tunnels = json.load(response)["tunnels"]
        except OSError:
            continue
        if tunnels:
            print(f"\nOpen this on your phone:  {tunnels[0]['public_url']}\n", flush=True)
            return
    print(f"\nngrok stopped. Run 'ngrok http {PORT}' on its own to see why.\n", flush=True)


if __name__ == "__main__":
    if not shutil.which("ngrok"):
        sys.exit("ngrok is not installed: https://ngrok.com/download")
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    tunnel = subprocess.Popen(["ngrok", "http", str(PORT)], stdout=subprocess.DEVNULL)
    threading.Thread(target=print_phone_url, args=(tunnel,), daemon=True).start()
    try:
        uvicorn.run("main:app", port=PORT, reload=True)
    finally:
        tunnel.terminate()
