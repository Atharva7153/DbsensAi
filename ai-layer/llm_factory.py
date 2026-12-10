# [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
# Used by BOTH DBSense Business and DBSense AI.
# STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
"""
Shared LLM Factory for DBSense AI Layer.
Centralizes Groq and local Ollama/OpenAI-compatible gateway configuration,
SSRF protection, 404/429 model auto-discovery fallback, and accurate reporting.
"""

import ipaddress
import json
import os
import re
import time
import urllib.request
from urllib.parse import urlparse
from context import request_gateway_url

PREFERRED_GROQ_MODELS = [
    "llama-3.3-70b-versatile",
    "openai/gpt-oss-120b",
    "openai/gpt-oss-20b",
    "qwen/qwen3.8-27b",
    "llama-3.1-8b-instant",
]

_CACHED_GROQ_MODEL = None


def _discover_groq_model(api_key: str, exclude=None) -> str:
    global _CACHED_GROQ_MODEL
    exclude = exclude or set()
    if _CACHED_GROQ_MODEL and _CACHED_GROQ_MODEL not in exclude:
        return _CACHED_GROQ_MODEL
    try:
        req = urllib.request.Request(
            "https://api.groq.com/openai/v1/models",
            headers={"Authorization": f"Bearer {api_key}", "User-Agent": "DBSenseAI/1.0"},
        )
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            ids = [m.get("id") for m in data.get("data", []) if m.get("id")]
            chat_ids = [
                mid for mid in ids
                if not re.search(r"whisper|guard|orpheus|tts|embed", mid, re.IGNORECASE)
                and mid not in exclude
            ]
            for pref in PREFERRED_GROQ_MODELS:
                if pref in chat_ids:
                    _CACHED_GROQ_MODEL = pref
                    return pref
            if chat_ids:
                _CACHED_GROQ_MODEL = chat_ids[0]
                return chat_ids[0]
    except Exception as e:
        print("Groq model discovery failed:", e)

    for fallback in PREFERRED_GROQ_MODELS:
        if fallback not in exclude:
            return fallback
    return "openai/gpt-oss-20b"


def _is_private_or_loopback_host(hostname: str) -> bool:
    if not hostname:
        return True
    lower = hostname.lower().strip("[]")
    if (
        lower == "localhost"
        or lower.endswith(".localhost")
        or lower.endswith(".local")
        or lower.endswith(".internal")
        or lower == "metadata.google.internal"
    ):
        return True
    try:
        ip = ipaddress.ip_address(lower)
        return (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        )
    except ValueError:
        return False


def is_safe_gateway_url(raw_url: str) -> bool:
    if not raw_url or not isinstance(raw_url, str):
        return False
    candidate = raw_url.strip()
    configured = (os.environ.get("CUSTOM_AI_API_URL") or "").strip()
    if configured and candidate.rstrip("/") == configured.rstrip("/"):
        return True
    try:
        parsed = urlparse(candidate)
        if parsed.scheme != "https":
            return False
        if parsed.username or parsed.password:
            return False
        if _is_private_or_loopback_host(parsed.hostname or ""):
            return False
        return True
    except Exception:
        return False


def is_local_llm_enabled() -> bool:
    return os.environ.get("USE_LOCAL_LLM", "false").strip().lower() == "true"


def get_llm(temperature: float = 0.2, max_tokens: int = 1200):
    """
    Return (llm_client, provider_label, model_name).
    """
    if is_local_llm_enabled():
        from langchain_openai import ChatOpenAI

        default_url = (os.environ.get("CUSTOM_AI_API_URL") or "http://127.0.0.1:11434/v1").strip()
        gateway_url = default_url
        api_key = os.environ.get("CUSTOM_AI_API_KEY") or "ollama"

        user_url = request_gateway_url.get()
        if user_url and is_safe_gateway_url(user_url):
            gateway_url = user_url.strip()
            if gateway_url.rstrip("/") != default_url.rstrip("/"):
                api_key = "external-gateway"

        model_name = os.environ.get("LOCAL_LLM_MODEL", "qwen3:8b")
        llm = ChatOpenAI(
            base_url=gateway_url,
            api_key=api_key,
            model=model_name,
            temperature=temperature,
            max_tokens=max(max_tokens, 2000),
            timeout=15,
            max_retries=1,
        )
        return llm, "OLLAMA", model_name

    api_key = os.environ.get("GROQ_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("GROQ_API_KEY is not set in the AI Layer environment")

    from langchain_groq import ChatGroq

    model_name = os.environ.get("GROQ_MODEL") or _CACHED_GROQ_MODEL or "llama-3.3-70b-versatile"
    llm = ChatGroq(model=model_name, api_key=api_key, temperature=temperature, max_tokens=max_tokens)
    return llm, "GROQ", model_name


def invoke_llm(messages, temperature: float = 0.2, max_tokens: int = 1200):
    """
    Invoke the configured LLM with 404/429 auto-discovery fallback and <think> tag stripping.
    """
    global _CACHED_GROQ_MODEL
    llm, provider, model_name = get_llm(temperature=temperature, max_tokens=max_tokens)
    start_time = time.time()
    actual_model = model_name

    if provider == "OLLAMA":
        response = llm.invoke(messages)
    else:
        from langchain_groq import ChatGroq

        api_key = os.environ.get("GROQ_API_KEY", "").strip()
        tried = set()
        response = None
        for _ in range(3):
            tried.add(actual_model)
            try:
                active_llm = llm if actual_model == model_name else ChatGroq(
                    model=actual_model,
                    api_key=api_key,
                    temperature=temperature,
                    max_tokens=min(max_tokens, 1000),
                )
                response = active_llm.invoke(messages)
                _CACHED_GROQ_MODEL = actual_model
                break
            except Exception as invoke_err:
                err_str = str(invoke_err)
                if "404" in err_str or "model_not_found" in err_str or "429" in err_str:
                    if _CACHED_GROQ_MODEL == actual_model:
                        _CACHED_GROQ_MODEL = None
                    next_model = _discover_groq_model(api_key, exclude=tried)
                    if next_model not in tried:
                        actual_model = next_model
                        continue
                raise invoke_err

    latency_ms = int((time.time() - start_time) * 1000)
    content = getattr(response, "content", str(response)) or ""
    content = re.sub(r"<think>.*?</think>\s*", "", content, flags=re.DOTALL).strip()

    print(f"\n[AI PROVIDER] {provider}\n[MODEL] {actual_model}\n[STATUS] SUCCESS\n[LATENCY] {latency_ms} ms\n")
    return {
        "content": content,
        "provider": provider,
        "model": actual_model,
        "latency_ms": latency_ms,
    }
