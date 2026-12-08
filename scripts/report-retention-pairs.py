#!/usr/bin/env python3
"""Read-only inventory for the Trindade Compose stack. There is no apply mode."""
import argparse
import datetime as dt
import json
import re
import subprocess
import sys
from collections import defaultdict

PROJECT = "trindade"
SERVICES = ("api", "web")
REPOS = {f"{PROJECT}-{s}": s for s in SERVICES}
CONTAINERS = {f"trindade-{s}-1": s for s in SERVICES}
ID = re.compile(r"sha256:[0-9a-f]{64}\Z")
CONTAINER_ID = re.compile(r"[0-9a-f]{64}\Z")
BASELINE_PREFIX = "pre-deploy-"
UTC = re.compile(r"[0-9]{8}T[0-9]{6}Z\Z")
T = "\t"
FMT = T.join((
    "{{.Name}}", "{{.Id}}", "{{.Image}}",
    '{{index .Config.Labels "com.docker.compose.project"}}',
    '{{index .Config.Labels "com.docker.compose.service"}}',
    "{{.State.Status}}", "{{if .State.Health}}{{.State.Health.Status}}{{end}}",
    '{{index .Config.Labels "com.docker.compose.project.config_files"}}',
))


def valid_utc(tag):
    tag = tag.removeprefix(BASELINE_PREFIX)
    if not UTC.fullmatch(tag):
        return False
    try:
        dt.datetime.strptime(tag, "%Y%m%dT%H%M%SZ")
    except ValueError:
        return False
    return True


def docker(*args):
    result = subprocess.run(
        ("docker", *args), capture_output=True, check=True, text=True, timeout=8
    )
    return result.stdout


def current(rows):
    out = {}
    for row in rows.splitlines():
        name, cid, image, project, service, status, health, compose = row.split(T)
        name = name.removeprefix("/")
        if (CONTAINERS.get(name) != service or service not in SERVICES
            or project != PROJECT or service in out or status != "running"
            or health != "healthy" or not compose or not ID.fullmatch(image)
            or not CONTAINER_ID.fullmatch(cid)):
            raise ValueError("Trindade container identity, health or Compose files could not be verified")
        out[service] = {"container": name, "container_id": cid, "image_id": image,
                        "compose_files": compose.split(",")}
    if set(out) != set(SERVICES) or out["api"]["compose_files"] != out["web"]["compose_files"]:
        raise ValueError("Both healthy services must use the same Compose configuration")
    return out


def tags(rows):
    out = {}
    for row in rows.splitlines():
        repo, tag, image = row.split(T)
        if repo not in REPOS:
            continue
        if not ID.fullmatch(image) or ((repo, tag) in out and out[(repo, tag)] != image):
            raise ValueError("Image inventory returned a malformed or ambiguous Trindade reference")
        out[(repo, tag)] = image
    return out


def build_report(active, refs, keep=3):
    history = defaultdict(dict)
    for (repo, tag), image in refs.items():
        if valid_utc(tag):
            history[tag][REPOS[repo]] = image
    live = tuple(active[s]["image_id"] for s in SERVICES)
    seen = {live}
    older, aliases, partial = [], [], []
    for tag, pair in sorted(history.items(), key=lambda x: x[0].removeprefix(BASELINE_PREFIX), reverse=True):
        if set(pair) != set(SERVICES):
            partial.append(tag)
            continue
        key = tuple(pair[s] for s in SERVICES)
        if key in seen:
            aliases.append(tag)
            continue
        seen.add(key)
        older.append({"utc_tag": tag, "images": pair})
    return {
        "mode": "report-only",
        "project": PROJECT,
        "collected_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "current_healthy_pair": active,
        "current_pair_dated_tags": sorted(
            (tag for tag, pair in history.items()
             if tuple(pair.get(s) for s in SERVICES) == live), reverse=True
        ),
        "keep_previous": keep,
        "previous_observed_pairs": older[:keep],
        "older_pairs_for_review_only": older[keep:],
        "incomplete_dated_tags": partial,
        "duplicate_or_current_dated_tags": aliases,
        "non_policy_tags_preserved": sorted(
            f"{repo}:{tag}" for repo, tag in refs if not valid_utc(tag)
        ),
        "rollback_rehearsal_verified": False,
        "deletion_enabled": False,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--phase", choices=("manual", "before", "after"), default="manual")
    p.add_argument("--keep", type=int, default=3)
    args = p.parse_args()
    if not 1 <= args.keep <= 50:
        p.error("--keep must be between 1 and 50")
    try:
        a = current(docker("inspect", "--format", FMT, *CONTAINERS))
        b = tags(docker("image", "ls", "--all", "--no-trunc", "--format",
                        T.join(("{{.Repository}}", "{{.Tag}}", "{{.ID}}"))))
        # Detect observable drift without claiming atomicity or authorizing cleanup.
        if a != current(docker("inspect", "--format", FMT, *CONTAINERS)):
            raise ValueError("The running pair changed during inventory")
        if b != tags(docker("image", "ls", "--all", "--no-trunc", "--format",
                            T.join(("{{.Repository}}", "{{.Tag}}", "{{.ID}}")))):
            raise ValueError("Trindade image references changed during inventory")
        result = build_report(a, b, args.keep)
        result["phase"] = args.phase
        print(json.dumps(result, indent=2))
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        if isinstance(exc, subprocess.SubprocessError):
            print(f"report-only: Docker query failed ({type(exc).__name__}); no inventory published", file=sys.stderr)
        else:
            print(f"report-only: {exc}; no inventory published", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
