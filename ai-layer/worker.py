# [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
# Used by BOTH DBSense Business and DBSense AI.
# STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
"""
Celery Worker & Local Task Runners for DBSense heavy AI/ML workloads:
- dbsense.analyze_database (/api/analyze)
- dbsense.compare_algorithms (/api/ml/compare-algorithms)
"""

import os
from dotenv import load_dotenv

try:
    from celery import Celery
except ImportError:
    Celery = None

env_path = os.path.join(os.path.dirname(__file__), "../.env")
load_dotenv(env_path)

from job_queue import update_job

REDIS_URL = (os.environ.get("REDIS_URL") or "redis://redis:6379/0").strip()

if Celery is not None:
    celery_app = Celery(
        "dbsense_worker",
        broker=os.environ.get("CELERY_BROKER_URL") or REDIS_URL,
        backend=os.environ.get("CELERY_RESULT_BACKEND") or REDIS_URL,
    )

    celery_app.conf.update(
        task_serializer="json",
        accept_content=["json"],
        result_serializer="json",
        timezone="UTC",
        enable_utc=True,
        task_acks_late=True,
        worker_prefetch_multiplier=1,
        result_expires=21600,
    )
else:
    celery_app = None


def execute_analyze_job(job_id: str, cfg: dict) -> dict:
    from agents.master_agent import MasterAgent

    ws_id = cfg.get("workspaceId") or "default"
    agent = MasterAgent(workspace_id=ws_id)
    final_results = None
    agent_times = {}

    update_job(job_id, status="running", stage="schema_discovery", progress=12)

    for event in agent.stream_workflow(cfg):
        evt_type = event.get("type")
        if evt_type == "progress":
            done_agents = event.get("completed_agents", [])
            agent_times = event.get("agent_times", agent_times)
            pct = min(95, max(15, int(round((len(done_agents) / 6.0) * 90)) + 10))
            update_job(
                job_id,
                status="running",
                stage=event.get("stage") or (done_agents[-1] if done_agents else "running"),
                progress=pct,
                completed_agents=done_agents,
                agent_times=agent_times,
            )
        elif evt_type == "complete":
            final_results = event.get("results") or {}
            agent_times = final_results.get("agent_times", agent_times)
        elif evt_type == "error":
            raise RuntimeError(event.get("error") or "AI pipeline reported an error")

    if final_results is None:
        final_results = agent.execute_workflow(cfg)
        agent_times = final_results.get("agent_times", agent_times)

    # Normalize payload shape to match synchronous /api/analyze return contract
    if isinstance(final_results, dict) and "results" in final_results:
        return final_results
    return {
        "success": True,
        "results": final_results,
        "agent_times": agent_times,
    }


def execute_compare_algorithms_job(job_id: str, payload: dict) -> dict:
    from benchmark_router import CompareAlgorithmsRequest, _execute_compare_algorithms

    def on_progress(stage: str, progress: int):
        update_job(job_id, status="running", stage=stage, progress=progress)

    req_model = CompareAlgorithmsRequest(**payload)
    return _execute_compare_algorithms(req_model, progress_cb=on_progress)


def _task_decorator(*args, **kwargs):
    if celery_app is not None:
        return celery_app.task(*args, **kwargs)
    return lambda fn: fn


@_task_decorator(name="dbsense.analyze_database", bind=True)
def analyze_database_task(self, job_id: str, cfg: dict):
    try:
        update_job(job_id, status="running", stage="started", progress=10)
        result = execute_analyze_job(job_id, cfg)
        update_job(job_id, status="completed", stage="completed", progress=100, result=result, error=None)
        return {"job_id": job_id, "status": "completed"}
    except Exception as err:
        update_job(job_id, status="failed", stage="failed", progress=100, error=str(err))
        raise


@_task_decorator(name="dbsense.compare_algorithms", bind=True)
def compare_algorithms_task(self, job_id: str, payload: dict):
    try:
        update_job(job_id, status="running", stage="loading_data", progress=10)
        result = execute_compare_algorithms_job(job_id, payload)
        update_job(job_id, status="completed", stage="completed", progress=100, result=result, error=None)
        return {"job_id": job_id, "status": "completed"}
    except Exception as err:
        update_job(job_id, status="failed", stage="failed", progress=100, error=str(err))
        raise
