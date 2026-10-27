"""Read-only production deployment guard. Does not create an intent or upload a file."""
import json
import subprocess
import urllib.error
import urllib.request
from urllib.parse import urlsplit

info = json.loads(subprocess.check_output(["docker", "inspect", "hsd-production-storage-bridge"], text=True))[0]
environment = dict(item.split("=", 1) for item in info["Config"]["Env"] if "=" in item)
endpoint = environment.get("OBJECT_STORAGE_PUBLIC_ENDPOINT", "")
origin = urlsplit(endpoint)
assert origin.scheme == "https" and origin.hostname and origin.path in ("", "/"), "Actual bridge signer must use an HTTPS origin"
assert environment.get("OBJECT_STORAGE_REQUIRE_HTTPS") == "true", "Bridge startup must reject insecure signing config"
assert environment.get("OBJECT_STORAGE_PUBLIC_PATH_PREFIX") == "/storage", "Unexpected storage reverse proxy prefix"
url = endpoint.rstrip("/") + "/storage/" + environment["OBJECT_STORAGE_BUCKET"] + "/private/group-codes/deployment-read-only-nonexistent"
try:
    response = urllib.request.urlopen(url, timeout=8)
except urllib.error.HTTPError as error:
    response = error
body = response.read(2000).decode(errors="replace")
assert response.code == 403 and "AccessDenied" in body and "<Error>" in body, "Storage must reach MinIO and refuse anonymous private reads"
print(json.dumps({"bridgeImage": info["Config"]["Image"], "signingOrigin": endpoint, "storageAnonymousRead": response.code, "storageResponse": "MinIO AccessDenied", "httpsRequired": True}))
