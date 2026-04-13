import os
import logging
import asyncio
import httpx
import json
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, UploadFile, Form, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
import services
from dotenv import load_dotenv

from groq import AsyncGroq
from deepgram import AsyncDeepgramClient
from deepgram.core.events import EventType

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
load_dotenv(override=True)

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Initialize SDK Clients
groq_client = AsyncGroq(api_key=os.getenv("GROQ_API_KEY"))
deepgram_client = AsyncDeepgramClient(api_key=os.getenv("DEEPGRAM_API_KEY"))

@app.get("/")
async def root():
    return {"message": "High-Speed AI Interview Backend is running"}

def log(msg):
    with open("backend_log.txt", "a") as f:
        f.write(str(msg) + "\n")
    print(msg, flush=True)

async def text_to_speech_24khz(text: str) -> bytes:
    """Uses Deepgram's insanely fast TTS API to convert text to 24kHz PCM Audio"""
    url = "https://api.deepgram.com/v1/speak?model=aura-asteria-en&encoding=linear16&sample_rate=24000"
    headers = {
        "Authorization": f"Token {os.getenv('DEEPGRAM_API_KEY')}",
        "Content-Type": "application/json"
    }
    payload = {"text": text}
    
    async with httpx.AsyncClient() as client:
        response = await client.post(url, headers=headers, json=payload, timeout=30.0)
        return response.content

@app.post("/interview/save")
async def save_interview_session(
    user_id: str = Form(...),
    transcript: str = Form(...),
    video: UploadFile = File(...)
):
    try:
        log(f"Received save request for user_id: {user_id}")
        # 1. Create DB entry to get a session_id
        session_id = services.create_interview_session(user_id=user_id, transcript=transcript)
        
        # 2. Upload video to storage using the newly generated session_id
        video_url = services.upload_video_to_supabase(file=video, user_id=user_id, session_id=session_id)
        
        # 3. Update the session_id with the public video_url
        services.update_session_video_url(session_id=session_id, video_url=video_url)
        
        log(f"Successfully saved session {session_id} and uploaded video to {video_url}")
        return {
            "status": "success",
            "session_id": session_id,
            "video_url": video_url
        }
    except Exception as e:
        log(f"Error saving interview session: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@app.websocket("/interview")
async def interview_endpoint(websocket: WebSocket):
    log("A WebSocket connection is attempting to connect...")
    await websocket.accept()
    log("New candidate connected via WebSocket.")

    # State variables for tracking sentences
    transcript_buffer = ""
    is_answering = False
    
    # Store chat history locally per-connection so users don't bleed context
    chat_history = [
        {"role": "system", "content": "You are a professional, friendly job interviewer. Maintain a conversational, encouraging tone. Ask ONE clear question at a time. Keep your responses extremely concise (under 3 sentences max). IMPORTANT: The candidate may answer in broken English, or completely in another language. You must try to understand their intent gracefully and accommodate them, but ALWAYS respond in clear, simple English (because our voice engine only speaks English). Evaluate them fairly regardless of grammar."}
    ]

    # 1. Setup Deepgram Live STT Connection
    try:
        # Deepgram Python SDK v6 Architecture (V1 endpoint for nova STT)
        async with deepgram_client.listen.v1.connect(
            model="nova-3",
            language="en",
            smart_format="true",
            interim_results="false",
            endpointing="700"
        ) as dg_connection:
            log("Deepgram STT Socket Active. Waiting for user audio chunks...")
            
            async def handle_ai_turn(user_text: str):
                nonlocal is_answering
                if is_answering:
                    return
                is_answering = True
                
                try:
                    log(f"Candidate asked: {user_text}")
                    chat_history.append({"role": "user", "content": user_text})
                    
                    # Push user transcript payload strictly as text to WebSocket
                    await websocket.send_text(json.dumps({
                        "type": "transcript",
                        "role": "user",
                        "content": user_text
                    }))
                    
                    # 2. Call Groq for 800-tokens-a-second LLM generation
                    completion = await groq_client.chat.completions.create(
                        model="llama-3.1-8b-instant",
                        messages=chat_history
                    )
                    ai_response = completion.choices[0].message.content
                    chat_history.append({"role": "assistant", "content": ai_response})
                    log(f"Groq LLM Output: {ai_response}")
                    
                    # Push AI transcript payload strictly as text to WebSocket
                    await websocket.send_text(json.dumps({
                        "type": "transcript",
                        "role": "assistant",
                        "content": ai_response
                    }))
                    
                    # 3. Stream through Deepgram TTS
                    pcm_audio_bytes = await text_to_speech_24khz(ai_response)
                    
                    # Send 24kHz Raw Linear16 PCM to React
                    log(f"Blasting {len(pcm_audio_bytes)} bytes of audio to React UI...")
                    await websocket.send_bytes(pcm_audio_bytes)
                    
                except Exception as e:
                    log(f"AI Turn Error: {e}")
                finally:
                    is_answering = False

            async def on_message(message):
                # Deepgram SDK v6 parsing
                nonlocal transcript_buffer
                # message is a ListenV2TurnInfo object
                if hasattr(message, "channel"):
                    sentence = message.channel.alternatives[0].transcript
                    if not sentence:
                        return
                    
                    if message.is_final:
                        transcript_buffer += sentence + " "
                        
                        # Endpointing triggered! The user stopped speaking.
                        if message.speech_final:
                            final_text = transcript_buffer.strip()
                            transcript_buffer = ""
                            if final_text:
                                asyncio.create_task(handle_ai_turn(final_text))

            async def on_error(error):
                log(f"Deepgram STT Error: {error}")

            dg_connection.on(EventType.MESSAGE, on_message)
            dg_connection.on(EventType.ERROR, on_error)

            # 4. Start Deepgram Listening Loop in the Background
            stt_task = asyncio.create_task(dg_connection.start_listening())

            try:
                # 5. Receive browser chunks and blast to Deepgram ears
                while True:
                    message_from_browser = await websocket.receive()
                    if message_from_browser["type"] == "websocket.disconnect":
                        log("Browser disconnected gracefully.")
                        break
                    
                    if "bytes" in message_from_browser and message_from_browser["bytes"]:
                        await dg_connection.send_media(message_from_browser["bytes"])
                        
            except WebSocketDisconnect:
                log("Browser WebSocket closed.")
            except Exception as e:
                log(f"Browser receiver error: {e}")
            finally:
                log("Closing STT session cleanly...")
                await dg_connection.send_close_stream()
                stt_task.cancel()

    except Exception as e:
        log(f"Failed to init Deepgram Live: {e}")
        await websocket.close()
