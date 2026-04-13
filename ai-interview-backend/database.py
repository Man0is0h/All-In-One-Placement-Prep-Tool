import os
import logging
from supabase import create_client, Client
from dotenv import load_dotenv

load_dotenv(override=True)

logger = logging.getLogger(__name__)

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_KEY")

if not SUPABASE_URL or not SUPABASE_KEY:
    logger.warning("SUPABASE_URL and/or SUPABASE_KEY are not set. Database integration will fail.")
    # We won't raise an error immediately on import to avoid crashing the app on startup if variables are missing
    supabase: Client = None 
else:
    supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)
