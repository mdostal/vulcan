import os
from local_names import register

port = int(os.environ.get("PORT", 8000))
register("widget", port)
