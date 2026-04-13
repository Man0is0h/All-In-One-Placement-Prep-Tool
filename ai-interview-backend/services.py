from fastapi import UploadFile
from database import supabase
import uuid
import logging

logger = logging.getLogger(__name__)

def create_interview_session(user_id: str, transcript: str, video_url: str = None) -> str:
    """
    Inserts a new row into interview_sessions and returns the auto-generated session_id.
    """
    if not supabase:
        raise RuntimeError("Supabase client is not initialized.")

    data = {
        "user_id": user_id,
        "transcript": transcript,
        "status": "pending"
    }
    
    if video_url:
        data["video_url"] = video_url
        
    response = supabase.table("interview_sessions").insert(data).execute()
    
    if not response.data:
        raise Exception("Failed to create interview session in database.")
        
    return response.data[0]["id"]

def update_session_video_url(session_id: str, video_url: str):
    """Updates the video_url for an existing session."""
    if not supabase:
        raise RuntimeError("Supabase client is not initialized.")
        
    supabase.table("interview_sessions").update({"video_url": video_url}).eq("id", session_id).execute()

def upload_video_to_supabase(file: UploadFile, user_id: str, session_id: str) -> str:
    """
    Uploads a video to Supabase Storage (interview-media) and returns its public URL.
    """
    if not supabase:
        raise RuntimeError("Supabase client is not initialized.")

    bucket_name = "interview-media"
    file_path = f"{user_id}/{session_id}/video.webm"
    
    # Read the file bytes directly
    file_bytes = file.file.read()
    
    # Upload to storage
    content_type = file.content_type if file.content_type else "video/webm"
    
    # upload returns a dictionary or StorageException
    supabase.storage.from_(bucket_name).upload(
        file=file_bytes,
        path=file_path,
        file_options={"content-type": content_type}
    )
    
    # Retrieve public URL
    public_url = supabase.storage.from_(bucket_name).get_public_url(file_path)
    
    return public_url
