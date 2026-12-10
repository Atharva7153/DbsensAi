# [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
# Used by BOTH DBSense Business and DBSense AI.
# STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
from contextvars import ContextVar
request_gateway_url = ContextVar('request_gateway_url', default=None)
