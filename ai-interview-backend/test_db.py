import os
import uuid
import json
import urllib.request
from dotenv import load_dotenv

load_dotenv(override=True)

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_KEY")

if not SUPABASE_URL or not SUPABASE_KEY:
    print("FAILED! Missing Env.")
    exit(1)

def push_dummy_data():
    dummy_user_id = str(uuid.uuid4())
    data = {
        "user_id": dummy_user_id,
        "transcript": "Hello World. This is a dummy transcript via raw urllib to bypass Python 3.14 httpx bugs.",
        "video_url": "https://example.com/test.webm",
        "status": "completed"
    }

    url = f"{SUPABASE_URL}/rest/v1/interview_sessions"
    
    req = urllib.request.Request(url, method="POST")
    req.add_header("apikey", SUPABASE_KEY)
    req.add_header("Authorization", f"Bearer {SUPABASE_KEY}")
    req.add_header("Content-Type", "application/json")
    req.add_header("Prefer", "return=representation")
    
    data_bytes = json.dumps(data).encode("utf-8")
    
    try:
        with urllib.request.urlopen(req, data=data_bytes) as response:
            if response.status >= 400:
                print("FAILED!")
                print(response.read().decode("utf-8"))
                return
            
            resp_body = response.read().decode("utf-8")
            resp_data = json.loads(resp_body)
            print("SUCCESS! Data Inserted!")
            print(f"Created Session ID: {resp_data[0]['id']}")
            
    except Exception as e:
        print("FAILED!")
        print(e)

push_dummy_data()
