#!/usr/bin/env python3
"""Nightly off-host backup of Wallaby: its database, media, and the keys in app.env.

The archive is encrypted to deploy/backup-public-key.asc (the private key is never on the VM) and
uploaded to an Azure Blob container with a time-based immutability policy, using the VM's managed
identity, so even a compromised VM can neither read old archives nor delete them early.
"""
import argparse
import base64
import datetime as dt
import json
import logging
import os
import re
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path

LOG = logging.getLogger("wallaby-backup")
APP = Path("/data/apps/wallaby")
CONFIG = Path("/etc/webstack/config.json")
PUBLIC_KEY = Path("/etc/wallaby/backup-public-key.asc")
CONTAINER = "wallaby-backups"
CHUNK = 8 * 1024 * 1024
API_VERSION = "2021-08-06"
NAME = re.compile(r"^wallaby-(\d{8})T\d{6}Z\.tar\.gpg$")


def keep(names, today, days):
    """The archives older than [days], which the immutability policy no longer holds."""
    cutoff = today - dt.timedelta(days=days)
    for name in names:
        match = NAME.fullmatch(name)
        if match and dt.datetime.strptime(match[1], "%Y%m%d").date() < cutoff:
            yield name


class Blobs:
    def __init__(self, account, client_id):
        if not re.fullmatch(r"[a-z0-9]{3,24}", account):
            raise ValueError("Invalid storage account name")
        self.base = f"https://{account}.blob.core.windows.net/{CONTAINER}"
        self.client_id = client_id
        self.token, self.expires = None, 0
        self.http = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def access_token(self):
        if self.token and self.expires > time.time() + 120:
            return self.token
        query = urllib.parse.urlencode({"api-version": "2018-02-01", "resource": "https://storage.azure.com/", "client_id": self.client_id})
        request = urllib.request.Request("http://169.254.169.254/metadata/identity/oauth2/token?" + query, headers={"Metadata": "true"})
        with self.http.open(request, timeout=30) as response:
            body = json.load(response)
        self.token, self.expires = body["access_token"], int(body["expires_on"])
        return self.token

    def call(self, method, path="", query=None, data=None, headers=None):
        url = self.base + (f"/{urllib.parse.quote(path)}" if path else "") + (f"?{urllib.parse.urlencode(query)}" if query else "")
        request = urllib.request.Request(url, data=data, method=method, headers={
            "Authorization": f"Bearer {self.access_token()}",
            "x-ms-version": API_VERSION,
            **(headers or {}),
        })
        for attempt in range(5):
            try:
                with self.http.open(request, timeout=120) as response:
                    return response.read()
            except urllib.error.HTTPError as error:
                if error.code < 500 or attempt == 4:
                    raise
            except urllib.error.URLError:
                if attempt == 4:
                    raise
            time.sleep(2 ** attempt)

    def upload(self, name, path):
        blocks = []
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(CHUNK), b""):
                block = base64.b64encode(uuid.uuid4().bytes).decode()
                self.call("PUT", name, {"comp": "block", "blockid": block}, chunk, {"Content-Length": str(len(chunk))})
                blocks.append(block)
        body = ("<?xml version=\"1.0\" encoding=\"utf-8\"?><BlockList>" + "".join(f"<Latest>{b}</Latest>" for b in blocks) + "</BlockList>").encode()
        # If-None-Match: an archive of the same name is never replaced.
        self.call("PUT", name, {"comp": "blocklist"}, body, {"Content-Length": str(len(body)), "If-None-Match": "*", "x-ms-blob-content-type": "application/pgp-encrypted"})

    def names(self):
        names, marker = [], None
        while True:
            query = {"restype": "container", "comp": "list", **({"marker": marker} if marker else {})}
            root = ET.fromstring(self.call("GET", query=query))
            names += [element.text for element in root.iter("Name")]
            marker = root.findtext("NextMarker")
            if not marker:
                return names

    def delete(self, name):
        self.call("DELETE", name)


def archive(workdir):
    """The encrypted archive of Wallaby's database dump, media and settings."""
    dump = workdir / "app_wallaby.dump"
    with dump.open("wb") as out:
        subprocess.run(["runuser", "-u", "postgres", "--", "pg_dump", "--format=custom", "--no-owner", "--no-acl", "--dbname", "app_wallaby"], stdout=out, check=True)
    encrypted = workdir / "wallaby.tar.gpg"
    tar = subprocess.Popen(["tar", "-cf", "-", "-C", str(workdir), dump.name, "-C", str(APP), "storage", "app.env", "image.env", "compose.yml", "app.json"], stdout=subprocess.PIPE)
    gnupg = tempfile.mkdtemp(dir=workdir)
    subprocess.run(["gpg", "--homedir", gnupg, "--batch", "--quiet", "--trust-model", "always", "--compress-algo", "zlib",
                    "--recipient-file", str(PUBLIC_KEY), "--output", str(encrypted), "--encrypt"], stdin=tar.stdout, check=True)
    tar.stdout.close()
    if tar.wait() != 0:
        raise RuntimeError("tar failed")
    return encrypted


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--retention-days", type=int, default=35)
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    config = json.loads(CONFIG.read_text())
    blobs = Blobs(config["storage_account"], config["identity_client_id"])
    now = dt.datetime.now(dt.timezone.utc)
    name = f"wallaby-{now:%Y%m%dT%H%M%SZ}.tar.gpg"
    with tempfile.TemporaryDirectory(prefix="wallaby-backup-", dir="/data/backups/wallaby") as directory:
        os.chmod(directory, 0o700)
        path = archive(Path(directory))
        size = path.stat().st_size
        blobs.upload(name, path)
    LOG.info("uploaded %s (%d bytes)", name, size)
    for old in keep(blobs.names(), now.date(), args.retention_days):
        try:
            blobs.delete(old)
            LOG.info("removed %s", old)
        except urllib.error.HTTPError as error:
            LOG.warning("kept %s: %s", old, error.code)


if __name__ == "__main__":
    main()
