# [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
# Used by BOTH DBSense Business and DBSense AI.
# STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
"""
Unified Async Job Queue for DBSense AI Layer.
Uses Celery + Redis in Docker/production, with a thread-safe in-process
executor fallback when Redis is not running (e.g. local non-Docker dev).
"""

from concurrent.futures import ThreadPoolExecutor
import json
import os
import threading
import time
import uuid
from typing import Any, Callable, Dict, Optional

JOB_PREFIX = "dbsense:job:"
JOB_TTL_SECONDS = 3600 * 6  # 6 hours

_LOCAL_JOBS: Dict[str, Dict[str, Any]] = {}
_LOCAL_LOCK = threading.Lock()
_LOCAL_EXECUTOR = ThreadPoolExecutor(max_workers=4, thread_name_prefix="dbsense-job")
_REDIS_CLIENT = None
_REDIS_CHECKED_AT = 0.0
_REDIS_AVAILABLE = False


def get_redis_url() -> str:
    return (os.environ.get("REDIS_URL") or os.environ.get("CELERY_BROKER_URL") or "").strip()


def _get_redis():
    """Return a connected Redis client if REDIS_URL is set and reachable, else None."""
    global _REDIS_CLIENT, _REDIS_CHECKED_AT, _REDIS_AVAILABLE
    url = get_redis_url()
    if not url:
        return None

    now = time.time()
    # Re-check reachability periodically if previously down so startup order heals quickly
    if _REDIS_CLIENT is not None and (_REDIS_AVAILABLE or (now - _REDIS_CHECKED_AT) < 5):
        if _REDIS_AVAILABLE:
            return _REDIS_CLIENT
        return None

    _REDIS_CHECKED_AT = now
    try:
        import redis
        client = redis.Redis.from_url(url, decode_responses=True, socket_connect_timeout=1.0, socket_timeout=2.0)
        client.ping()
        _REDIS_CLIENT = client
        _REDIS_AVAILABLE = True
        return client
    except Exception:
        _REDIS_CLIENT = None
        _REDIS_AVAILABLE = False
        return None


def is_celery_enabled() -> bool:
    mode = (os.environ.get("JOB_QUEUE_MODE") or "auto").strip().lower()
    if mode == "local":
        return False
    return _get_redis() is not None


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def init_job(job_type: str, workspace_id: str = "default", meta: Optional[Dict[str, Any]] = None) -> str:
    job_id = str(uuid.uuid4())
    record = {
        "job_id": job_id,
        "job_type": job_type,
        "workspace_id": workspace_id,
        "status": "queued",
        "stage": "queued",
        "progress": 5,
        "completed_agents": [],
        "agent_times": {},
        "result": None,
        "error": None,
        "meta": meta or {},
        "created_at": _now_iso(),
        "updated_at": _now_iso(),
    }
    _save_job(job_id, record)
    return job_id


def _save_job(job_id: str, record: Dict[str, Any]) -> None:
    record["updated_at"] = _now_iso()
    r = _get_redis()
    if r is not None:
        try:
            r.setex(f"{JOB_PREFIX}{job_id}", JOB_TTL_SECONDS, json.dumps(record, default=str))
            r.publish(f"{JOB_PREFIX}events:{job_id}", json.dumps(record, default=str))
            return
        except Exception:
            pass

    with _LOCAL_LOCK:
        _LOCAL_JOBS[job_id] = record


def get_job(job_id: str) -> Optional[Dict[str, Any]]:
    r = _get_redis()
    if r is not None:
        try:
            raw = r.get(f"{JOB_PREFIX}{job_id}")
            if raw:
                return json.loads(raw)
        except Exception:
            pass

    with _LOCAL_LOCK:
        rec = _LOCAL_JOBS.get(job_id)
        return dict(rec) if rec else None


def update_job(job_id: str, **updates: Any) -> Optional[Dict[str, Any]]:
    current = get_job(job_id) or {"job_id": job_id, "created_at": _now_iso()}
    current.update(updates)
    _save_job(job_id, current)
    return current


def enqueue_task(
    job_type: str,
    celery_task_name: str,
    task_args: list,
    local_runner: Callable[[str, Any], Dict[str, Any]],
    workspace_id: str = "default",
    meta: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Create a job record, enqueue onto Celery if Redis is active,
    or execute via the local ThreadPoolExecutor fallback.
    """
    job_id = init_job(job_type=job_type, workspace_id=workspace_id, meta=meta)

    if is_celery_enabled():
        try:
            from worker import celery_app
            celery_app.send_task(celery_task_name, args=[job_id, *task_args])
            return {
                "job_id": job_id,
                "status": "queued",
                "backend": "celery-redis",
            }
        except Exception as celery_err:
            # Fall back to local thread execution if worker dispatch fails unexpectedly
            print(f"[job_queue] Celery dispatch fallback ({celery_err}); using local executor")

    def _run_local():
        try:
            update_job(job_id, status="running", stage="started", progress=10)
            result = local_runner(job_id, *task_args)
            update_job(job_id, status="completed", stage="completed", progress=100, result=result, error=None)
        except Exception as err:
            update_job(job_id, status="failed", stage="failed", progress=100, error=str(err))

    _LOCAL_EXECUTOR.submit(_run_local)
    return {
        "job_id": job_id,
        "status": "queued",
        "backend": "local-thread",
    }
