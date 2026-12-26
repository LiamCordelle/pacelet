"""Save a temporary Cloudflare Access service token for the synthetic pilot."""
import getpass
import json
import os
from pathlib import Path
import sys
import warnings


def main():
    if not sys.stdin.isatty():
        sys.exit("Run this helper in your own Terminal.")
    warnings.simplefilter("error", getpass.GetPassWarning)
    path = Path(__file__).resolve().parents[1] / ".wrangler" / "pilot-access.json"
    path.parent.mkdir(mode=0o700, exist_ok=True)
    if path.exists():
        sys.exit("A pilot token is already saved. No changes made.")
    print("Paste each value and press Return. Both inputs are hidden.")
    client = getpass.getpass("Client ID: ").strip()
    if not client.endswith(".access") or not client.isascii() or " " in client:
        sys.exit("Expected the service token Client ID ending in .access. Nothing saved.")
    secret = getpass.getpass("Client Secret: ").strip()
    if len(secret) < 20 or not all(33 <= ord(c) <= 126 for c in secret):
        sys.exit("Check the Client Secret and try again. Nothing saved.")
    data = json.dumps({"accessId": client, "accessSecret": secret})
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as out:
        out.write(data)
    print("Pilot token saved locally. No network requests made.")


if __name__ == "__main__":
    main()
