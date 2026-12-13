# [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
# Used by BOTH DBSense Business and DBSense AI.
# STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
from fastapi import FastAPI, HTTPException, Request, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, JSONResponse
from pydantic import BaseModel
from typing import Dict, Any, List, Optional
from dotenv import load_dotenv
from langchain_core.messages import SystemMessage, HumanMessage, AIMessage
import asyncio
import json
import os
import re

from context import request_gateway_url
from job_queue import enqueue_task, get_job, is_celery_enabled
from worker import execute_analyze_job
from llm_factory import invoke_llm
from agents.master_agent import MasterAgent
from agents.rag_agent import RAGKnowledgeAgent
from agents.visualization_agent import VisualizationAgent
from ml_router import router as ml_router
from eda_router import router as eda_router
from benchmark_router import router as benchmark_router

def _sanitize_markdown_mermaid_blocks(text: str) -> str:
    """Clean any fenced Mermaid blocks in Markdown responses using VisualizationAgent rules."""
    if not text or not isinstance(text, str):
        return text

    def _replace_fence(match):
        sanitized = VisualizationAgent.sanitize_mermaid_code(match.group(1))
        return f"```mermaid\n{sanitized}\n```" if sanitized else ""

    return re.sub(r"```mermaid\s*([\s\S]*?)```", _replace_fence, text, flags=re.IGNORECASE)


env_path = os.path.join(os.path.dirname(__file__), "../.env")
load_dotenv(env_path)

app = FastAPI(title="DBSense AI Layer API")


@app.middleware("http")
async def add_gateway_url_to_context(request: Request, call_next):
    user_url = request.headers.get("x-ai-gateway-url")
    token = request_gateway_url.set(user_url) if user_url else None
    try:
        response = await call_next(request)
        return response
    finally:
        if token is not None:
            request_gateway_url.reset(token)


app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(ml_router)
app.include_router(eda_router)
app.include_router(benchmark_router)


class ConnectionConfig(BaseModel):
    dbType: str
    host: str = "localhost"
    dbName: str = ""
    username: str = ""
    password: str = ""
    filename: str = ""
    workspaceId: str = "default"
    dynamicKpis: List[Dict[str, Any]] = []


class QueryRequest(BaseModel):
    query: str
    schemaContext: Dict[str, Any] = {}
    chatHistory: List[Dict[str, Any]] = []
    workspaceId: str = "default"


class RagRetrieveRequest(BaseModel):
    query: str
    workspaceId: str = "default"
    top_k: int = 5


class ChatRequest(BaseModel):
    messages: List[Dict[str, str]]


@app.get("/health")
def health_check():
    return {
        "status": "ok",
        "service": "AI Layer",
        "queue_backend": "celery-redis" if is_celery_enabled() else "local-thread",
    }


@app.api_route("/ping", methods=["GET", "HEAD"])
def ping():
    return "pong"


@app.post("/api/analyze")
def analyze_database(
    config: ConnectionConfig,
    request: Request,
    sync: bool = Query(default=False, description="Set true for blocking legacy execution"),
):
    try:
        ws_id = request.headers.get("x-workspace-id") or config.workspaceId or "default"
        cfg = config.model_dump()
        cfg["workspaceId"] = ws_id
        if sync:
            agent = MasterAgent(workspace_id=ws_id)
            return agent.execute_workflow(cfg)

        dispatch = enqueue_task(
            job_type="analyze",
            celery_task_name="dbsense.analyze_database",
            task_args=[cfg],
            local_runner=execute_analyze_job,
            workspace_id=ws_id,
            meta={"dbType": cfg.get("dbType"), "dbName": cfg.get("dbName") or cfg.get("filename")},
        )
        job_id = dispatch["job_id"]
        return JSONResponse(
            status_code=202,
            content={
                "success": True,
                "async": True,
                "job_id": job_id,
                "status": dispatch["status"],
                "backend": dispatch["backend"],
                "status_url": f"/api/jobs/{job_id}",
                "stream_url": f"/api/jobs/{job_id}/stream",
            },
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/api/jobs/{job_id}")
def get_job_status(job_id: str):
    job = get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail=f"Job '{job_id}' not found or expired")
    return job


@app.get("/api/jobs/{job_id}/stream")
async def stream_job_status(job_id: str, request: Request):
    initial = get_job(job_id)
    if not initial:
        raise HTTPException(status_code=404, detail=f"Job '{job_id}' not found or expired")

    async def event_generator():
        last_signature = None
        while True:
            if await request.is_disconnected():
                break
            current = get_job(job_id)
            if not current:
                yield f"data: {json.dumps({'job_id': job_id, 'status': 'failed', 'error': 'Job expired'})}\n\n"
                break

            sig = (
                current.get("status"),
                current.get("stage"),
                current.get("progress"),
                current.get("updated_at"),
            )
            if sig != last_signature:
                last_signature = sig
                yield f"data: {json.dumps(current, default=str)}\n\n"

            if current.get("status") in ("completed", "failed"):
                break
            await asyncio.sleep(0.5)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/api/analyze-stream")
def analyze_database_stream(config: ConnectionConfig, request: Request):
    ws_id = request.headers.get("x-workspace-id") or config.workspaceId or "default"
    cfg = config.model_dump()
    cfg["workspaceId"] = ws_id

    async def event_generator():
        agent = MasterAgent(workspace_id=ws_id)
        try:
            for event in agent.stream_workflow(cfg):
                yield f"data: {json.dumps(event)}\n\n"
        except Exception as e:
            yield f"data: {json.dumps({'type': 'error', 'error': str(e)})}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


@app.post("/api/rag-retrieve")
def rag_retrieve(req: RagRetrieveRequest, request: Request):
    try:
        ws_id = request.headers.get("x-workspace-id") or req.workspaceId or "default"
        rag_agent = RAGKnowledgeAgent(workspace_id=ws_id)
        chunks, latency_ms = rag_agent.query_knowledge_base(req.query or "database schema", top_k=req.top_k)
        stats = rag_agent.get_knowledge_base_stats()
        return {
            "success": True,
            "chunks": chunks,
            "latency_ms": latency_ms,
            "total_chunks": stats.get("chunks", len(chunks)),
            "collection": stats.get("collection"),
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/rag-query")
def rag_query(request_body: QueryRequest, request: Request):
    try:
        ws_id = request.headers.get("x-workspace-id") or request_body.workspaceId or "default"
        rag_agent = RAGKnowledgeAgent(workspace_id=ws_id)
        retrieved_chunks, retrieval_latency_ms = rag_agent.query_knowledge_base(
            request_body.query or "database schema", top_k=5
        )
        stats = rag_agent.get_knowledge_base_stats()

        if retrieved_chunks:
            context_str = "\n\n".join(
                [f"{chunk.get('title', 'Chunk')}: {chunk.get('content', '')}" for chunk in retrieved_chunks]
            )
            context_source = "ChromaDB vector search"
        else:
            fallback_tables = request_body.schemaContext.get("tables", [])
            if fallback_tables:
                context_str = "\n\n".join(
                    [f"{t.get('title', 'Table')}: {t.get('content', '')}" for t in fallback_tables[:10]]
                )
                retrieved_chunks = fallback_tables[:5]
                context_source = "request schema context"
            else:
                context_str = "No schema context available."
                context_source = "none"

        system_prompt = f"""You are an expert Database Architect and Data Analyst assistant.
Use the provided Context (retrieved via {context_source}) to accurately answer the user's questions about their database schema and data.
Be concise, professional, and do not hallucinate tables or columns not present in the context.

Context:
{context_str}"""

        messages = [SystemMessage(content=system_prompt)]
        for msg in request_body.chatHistory:
            role = msg.get("role", "")
            content = msg.get("content", "")
            if role == "user":
                messages.append(HumanMessage(content=content))
            elif role == "assistant":
                messages.append(AIMessage(content=content))
        messages.append(HumanMessage(content=request_body.query or "Hello"))

        llm_res = invoke_llm(messages, temperature=0.2, max_tokens=1200)
        return {
            "success": True,
            "answer": _sanitize_markdown_mermaid_blocks(llm_res["content"]),
            "confidence": 96 if context_source == "ChromaDB vector search" else 88,
            "provider": f"{llm_res['provider']} ({llm_res['model']})",
            "model": llm_res["model"],
            "retrievalLatencyMs": retrieval_latency_ms,
            "totalChunks": stats.get("chunks", len(retrieved_chunks)),
            "retrievedChunks": retrieved_chunks,
            "contextSource": context_source,
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/chat")
def chat(request: ChatRequest):
    try:
        lc_messages = []
        for msg in request.messages:
            role = msg.get("role", "")
            content = msg.get("content", "")
            if role == "user":
                lc_messages.append(HumanMessage(content=content))
            elif role == "assistant":
                lc_messages.append(AIMessage(content=content))
            elif role == "system":
                lc_messages.append(SystemMessage(content=content))

        if not lc_messages:
            raise HTTPException(status_code=400, detail="No messages provided")

        llm_res = invoke_llm(lc_messages, temperature=0.3, max_tokens=1200)
        return {
            "success": True,
            "response": _sanitize_markdown_mermaid_blocks(llm_res["content"]),
            "provider": f"{llm_res['provider']} ({llm_res['model']})",
            "model": llm_res["model"],
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
