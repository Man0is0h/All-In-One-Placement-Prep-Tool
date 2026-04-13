"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Camera, CameraOff, Mic, MicOff, Bug, Circle, Square, RotateCcw } from "lucide-react";
import { Canvas } from '@react-three/fiber';
import { Avatar } from '@/components/Avatar';

export default function Home() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const playbackRef = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<string>("");
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [isMicActive, setIsMicActive] = useState(false);

  // Debug mode
  const [logs, setLogs] = useState<string[]>([]);
  const [showDebug, setShowDebug] = useState(false);

  // UX & Layout State
  const [showFullscreenWarning, setShowFullscreenWarning] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // WebSocket & Interview State
  const wsRef = useRef<WebSocket | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const videoRecorderRef = useRef<MediaRecorder | null>(null);
  const videoChunksRef = useRef<BlobPart[]>([]);
  const transcriptRef = useRef<{role: string, content: string}[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const nextAudioTimeRef = useRef<number>(0);
  const [isInterviewing, setIsInterviewing] = useState(false);
  const [aiIsSpeaking, setAiIsSpeaking] = useState(false);

  const addLog = (msg: string) => setLogs(prev => [...prev, `${new Date().toLocaleTimeString()}: ${msg}`]);

  const startMedia = async () => {
    try {
      setError("");
      setLogs([]); // clear old logs
      addLog("Starting media request...");

      let mediaStream;

      try {
        addLog("Attempting: { video: true, audio: true }");
        mediaStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        addLog("Success getting both video and audio.");
      } catch (err: any) {
        addLog(`Error getting both: ${err.name} - ${err.message}`);

        if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError' || err.name === 'NotReadableError') {
          try {
            addLog("Fallback 1: Attempting { video: false, audio: true }");
            mediaStream = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
            setError("Camera unavailable. Proceeding with microphone only.");
            addLog("Success getting audio only.");
          } catch (audioErr: any) {
            addLog(`Error getting audio only: ${audioErr.name} - ${audioErr.message}`);
            try {
              addLog("Fallback 2: Attempting { video: true, audio: false }");
              mediaStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
              setError("Microphone unavailable. Proceeding with camera only.");
              addLog("Success getting video only.");
            } catch (videoErr: any) {
              addLog(`Error getting video only: ${videoErr.name} - ${videoErr.message}`);
              throw new Error("Unable to access any media devices (Camera or Microphone).");
            }
          }
        } else {
          throw err;
        }
      }

      setStream((prevStream) => {
        if (prevStream) prevStream.getTracks().forEach(t => t.stop());
        return mediaStream;
      });

      if (videoRef.current) {
        addLog("Assigning stream to video element.");
        videoRef.current.srcObject = mediaStream;
      }
      setIsCameraActive(mediaStream.getVideoTracks().length > 0);
      setIsMicActive(mediaStream.getAudioTracks().length > 0);
    } catch (err: any) {
      addLog(`Fatal Error: ${err.name} - ${err.message}`);
      let errorMessage = "Failed to access media devices. Please ensure permissions are granted.";
      if (err.name === 'NotAllowedError') {
        errorMessage = "Permission to access camera/microphone was denied. Please allow it in your browser settings.";
      } else if (err.message) {
        errorMessage = err.message;
      }
      setError(`Error: ${errorMessage}`);
      console.error("Error accessing media devices.", err);
    }
  };

  const stopMedia = () => {
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      setStream(null);
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      setIsCameraActive(false);
      setIsMicActive(false);
      addLog("Media stopped by user.");
    }
  };

  const toggleCamera = () => {
    if (stream) {
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.enabled = !videoTrack.enabled;
        setIsCameraActive(videoTrack.enabled);
        addLog(`Camera toggled: ${videoTrack.enabled ? 'ON' : 'OFF'}`);
      }
    }
  };

  const toggleMic = () => {
    if (stream) {
      const audioTrack = stream.getAudioTracks()[0];
      if (audioTrack) {
        audioTrack.enabled = !audioTrack.enabled;
        setIsMicActive(audioTrack.enabled);
        addLog(`Microphone toggled: ${audioTrack.enabled ? 'ON' : 'OFF'}`);
      }
    }
  };

  // --- INTERVIEW LOGIC (WebSockets) ---
  const handleStartClick = () => {
    if (!stream) {
      addLog("Cannot start interview: No media stream active.");
      return;
    }
    setShowFullscreenWarning(true);
  };

  const confirmAndStartInterview = async () => {
    setShowFullscreenWarning(false);

    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      try {
        await document.documentElement.requestFullscreen();
      } catch (err) {
        setError("Fullscreen mode is required to start the interview.");
        addLog("Fullscreen request denied.");
        return;
      }
    }

    addLog("Connecting to AI Backend (ws://localhost:8000/interview)...");

    // Initialize Audio Context for AI Voice Output
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    audioCtxRef.current = new AudioContextClass({ sampleRate: 24000 });
    analyserRef.current = audioCtxRef.current.createAnalyser();
    analyserRef.current.fftSize = 64;
    analyserRef.current.connect(audioCtxRef.current.destination);
    
    nextAudioTimeRef.current = 0;

    const ws = new WebSocket("ws://localhost:8000/interview");
    wsRef.current = ws;

    ws.onopen = () => {
      addLog("WebSocket connected! Starting audio stream...");
      setIsInterviewing(true);
      transcriptRef.current = [];

      try {
        // Just extract the Audio track for the STT pipeline to minimize bandwidth
        const audioStream = new MediaStream(stream!.getAudioTracks());
        const recorder = new MediaRecorder(audioStream, { mimeType: 'audio/webm' });
        mediaRecorderRef.current = recorder;

        recorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) {
            addLog(`Generated audio chunk: ${e.data.size} bytes`);
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(e.data);
            }
          } else {
            addLog("Empty chunk generated");
          }
        };

        recorder.onstop = () => {
          addLog("Microphone streaming stopped.");
        };

        // Blast audio chunks to the backend every 500ms
        recorder.start(500);

        // Record full AV to send to Supabase later
        videoChunksRef.current = [];
        const videoRecorder = new MediaRecorder(stream!, { mimeType: "video/webm" });
        videoRecorderRef.current = videoRecorder;
        videoRecorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) {
            videoChunksRef.current.push(e.data);
          }
        };
        videoRecorder.start();

      } catch (err: any) {
        addLog(`Failed to start MediaRecorder for WebSocket stream: ${err.message}`);
        setError("Your browser does not support streaming audio over WebSockets.");
        ws.close();
      }
    };

    ws.onmessage = async (event) => {
      if (typeof event.data === "string") {
        try {
          const parsed = JSON.parse(event.data);
          if (parsed.type === "transcript") {
            transcriptRef.current.push({ role: parsed.role, content: parsed.content });
            addLog(`${parsed.role === 'user' ? 'You' : 'AI'}: ${parsed.content}`);
          }
        } catch {
          addLog(`Server API: ${event.data}`);
        }
      } else if (event.data instanceof Blob) {
        setAiIsSpeaking(true);
        // Gemini sends 24kHz 16-bit PCM Audio
        try {
          const arrayBuffer = await event.data.arrayBuffer();
          const int16Array = new Int16Array(arrayBuffer);
          const float32Array = new Float32Array(int16Array.length);
          for (let i = 0; i < int16Array.length; i++) {
            float32Array[i] = int16Array[i] / 32768.0;
          }

          if (audioCtxRef.current) {
            const audioBuffer = audioCtxRef.current.createBuffer(1, float32Array.length, 24000);
            audioBuffer.getChannelData(0).set(float32Array);

            const source = audioCtxRef.current.createBufferSource();
            source.buffer = audioBuffer;
            
            if (analyserRef.current) {
              source.connect(analyserRef.current);
            } else {
              source.connect(audioCtxRef.current.destination);
            }

            // Scheduling logic to prevent stuttering/gaps
            const currentTime = audioCtxRef.current.currentTime;
            if (nextAudioTimeRef.current < currentTime) {
              nextAudioTimeRef.current = currentTime;
            }
            source.start(nextAudioTimeRef.current);
            nextAudioTimeRef.current += audioBuffer.duration;

            // Turn off speaking indicator when audio finishes
            source.onended = () => {
              if (audioCtxRef.current && audioCtxRef.current.currentTime >= nextAudioTimeRef.current - 0.1) {
                setAiIsSpeaking(false);
              }
            };
          }
        } catch (e: any) {
          addLog(`Audio loop error: ${e.message}`);
        }
      }
    };

    ws.onerror = (e) => {
      addLog("WebSocket Error occurred.");
      console.error(e);
      stopInterview();
    };

    ws.onclose = () => {
      addLog("WebSocket disconnected.");
      stopInterview();
    };
  };

  const stopInterview = () => {
    // Handle Supabase upload
    if (videoRecorderRef.current && videoRecorderRef.current.state !== 'inactive') {
      videoRecorderRef.current.onstop = async () => {
        const blob = new Blob(videoChunksRef.current, { type: 'video/webm' });
        const fullTranscript = transcriptRef.current.map(t => `${t.role.toUpperCase()}: ${t.content}`).join("\n\n");
        const formData = new FormData();
        formData.append("user_id", crypto.randomUUID());
        formData.append("transcript", fullTranscript || "No transcript recorded.");
        formData.append("video", blob, "interview.webm");

        try {
          addLog("Uploading interview data to backend...");
          const res = await fetch("http://localhost:8000/interview/save", {
            method: "POST",
            body: formData,
          });
          const data = await res.json();
          addLog(`Saved successfully to Supabase! Session: ${data.session_id}`);
        } catch (e: any) {
          addLog(`Upload failed: ${e.message}`);
        }
      };
      videoRecorderRef.current.stop();
    }

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.close();
    }
    if (audioCtxRef.current) {
      analyserRef.current?.disconnect();
      audioCtxRef.current.close();
      audioCtxRef.current = null;
      analyserRef.current = null;
    }
    setIsInterviewing(false);
    setAiIsSpeaking(false);
    addLog("Ended interview session.");
  };

  // -----------------------

  const handleVideoRef = (node: HTMLVideoElement | null) => {
    videoRef.current = node;
    // Only assign if it's not already assigned, prevents infinite render loops
    if (node && stream && node.srcObject !== stream) {
      node.srcObject = stream;
    }
  };

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (stream) {
        stream.getTracks().forEach((track) => track.stop());
      }
    };
  }, [stream]);

  // Strict Fullscreen Enforcement Rule
  useEffect(() => {
    const handleFullscreenChange = () => {
      const isCurrentlyFullscreen = !!document.fullscreenElement;
      setIsFullscreen(isCurrentlyFullscreen);

      // If we are no longer in fullscreen, check if we are currently interviewing
      if (!isCurrentlyFullscreen && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        addLog("User exited fullscreen mode. Terminating session...");
        setError("Interview terminated: You exited fullscreen mode.");
        stopInterview();
      }
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
    };
  }, []);

  return (
    <div className={`min-h-screen flex flex-col items-center justify-center font-sans text-slate-900 selection:bg-primary/20 relative overflow-hidden antialiased transition-all duration-700 ${isFullscreen ? 'p-0 bg-black' : 'p-4 md:p-8 bg-slate-50'}`}>
      {/* Soft decorative background glows (very subtle) */}
      <div className={`absolute top-[-10%] left-[-10%] w-[50vw] h-[50vw] rounded-full bg-indigo-500/5 blur-[120px] pointer-events-none z-0 transition-opacity duration-700 ${isFullscreen ? 'opacity-0' : 'opacity-100'}`} />
      <div className={`absolute bottom-[-10%] right-[-10%] w-[40vw] h-[40vw] rounded-full bg-teal-500/5 blur-[100px] pointer-events-none z-0 transition-opacity duration-700 ${isFullscreen ? 'opacity-0' : 'opacity-100'}`} />

      {/* Main Container - Centered pristine card normally, edge-to-edge in fullscreen */}
      <div className={`relative w-full overflow-hidden z-10 flex flex-col items-center justify-center transition-all duration-700 group ${isFullscreen
          ? "h-screen max-w-none rounded-none border-none shadow-none bg-black"
          : "max-w-5xl aspect-[16/10] sm:aspect-video bg-white rounded-[2rem] shadow-[0_20px_60px_-15px_rgba(0,0,0,0.05)] border border-slate-100"
        }`}>

        {stream ? (
          <>
            {isInterviewing ? (
              <div className="absolute inset-0 w-full h-full bg-gradient-to-b from-slate-900 to-slate-800 z-10 transition-opacity duration-1000 animate-fade-in">
                 <Canvas camera={{ position: [0, -0.5, 3], fov: 45 }}>
                   <ambientLight intensity={0.5} />
                   <directionalLight position={[10, 10, 5]} intensity={1.5} color="#ffffff" />
                   <directionalLight position={[-10, 10, -5]} intensity={0.5} color="#818cf8" />
                   <Avatar analyser={analyserRef.current} />
                 </Canvas>
                 <div className="absolute bottom-6 right-6 w-48 aspect-video rounded-xl overflow-hidden border border-white/20 shadow-2xl z-20">
                    <video
                      ref={handleVideoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-cover scale-x-[-1]"
                    />
                 </div>
              </div>
            ) : (
              <>
                <video
                  ref={handleVideoRef}
                  autoPlay
                  playsInline
                  muted
                  onLoadedMetadata={(e) => {
                    addLog("Video metadata loaded, playing feed.");
                    (e.target as HTMLVideoElement).play().catch(err => addLog(`Play error: ${err.message}`));
                  }}
                  className="absolute inset-0 w-full h-full object-cover scale-x-[-1] transition-opacity duration-1000 animate-fade-in"
                />
                <div className="absolute inset-0 shadow-[inset_0_0_80px_rgba(0,0,0,0.06)] pointer-events-none" />
              </>
            )}
          </>
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-slate-500 bg-slate-50/30">
            <div className="p-6 rounded-3xl bg-white mb-8 shadow-[0_4px_20px_rgb(0,0,0,0.03)] border border-slate-100">
              <Camera size={48} className="text-slate-300" strokeWidth={1.5} />
            </div>
            <h1 className="text-4xl md:text-5xl font-extrabold tracking-tight text-slate-800 mb-4 text-soft text-center px-4">
              AI Interview Simulation
            </h1>
            <p className="text-lg font-medium tracking-wide text-slate-500 mb-12 text-center max-w-md px-4">
              Ready when you are. Connect your hardware to begin the session.
            </p>

            <Button onClick={startMedia} size="lg" className="h-14 px-10 text-lg rounded-full font-medium bg-slate-900 hover:bg-slate-800 text-white shadow-[0_8px_20px_-6px_rgba(0,0,0,0.2)] transition-all duration-300 hover:-translate-y-0.5">
              <Camera className="mr-3 h-5 w-5" />
              Initialize Camera
            </Button>
          </div>
        )}

        {/* Status Overlays */}
        {stream && (
          <>
            <div className="absolute top-6 right-6 flex gap-3 transition-opacity duration-300 z-50">
              {!isCameraActive && (
                <div className="bg-red-50 p-2.5 rounded-full text-red-600 border border-red-100 shadow-sm transition-transform hover:scale-105">
                  <CameraOff size={20} strokeWidth={2} />
                </div>
              )}
              {!isMicActive && (
                <div className="bg-red-50 p-2.5 rounded-full text-red-600 border border-red-100 shadow-sm transition-transform hover:scale-105">
                  <MicOff size={20} strokeWidth={2} />
                </div>
              )}
            </div>

            <Button
              variant="outline"
              size="icon"
              className="absolute top-6 left-6 h-10 w-10 rounded-full bg-white/80 text-slate-500 hover:text-slate-900 hover:bg-white backdrop-blur-md border-transparent shadow-[0_4px_12px_rgba(0,0,0,0.05)] transition-colors z-50"
              onClick={() => setShowDebug(!showDebug)}
            >
              <Bug size={18} strokeWidth={1.5} />
            </Button>

            {/* AI Status Visualizer Pill (Linear aesthetic) */}
            {isInterviewing && (
              <div className="absolute top-6 left-1/2 -translate-x-1/2 flex items-center gap-3 bg-white/95 backdrop-blur-xl border border-slate-200/60 text-slate-700 px-6 py-2.5 rounded-full shadow-[0_8px_30px_rgba(0,0,0,0.06)] transition-all duration-300 z-50 animate-fade-in">
                <div className="relative flex h-3 w-3 items-center justify-center">
                  <div className={`absolute inline-flex h-full w-full rounded-full opacity-40 ${aiIsSpeaking ? 'bg-indigo-500 animate-pulse-ring' : 'bg-slate-400'}`}></div>
                  <div className={`relative inline-flex rounded-full h-2 w-2 ${aiIsSpeaking ? 'bg-indigo-500' : 'bg-slate-400'}`}></div>
                </div>
                <span className="text-xs font-semibold tracking-wider uppercase text-slate-600">
                  {aiIsSpeaking ? "Speaking" : "Listening"}
                </span>
              </div>
            )}

            {/* Extremely subtle border highlight when active */}
            {isInterviewing && (
              <div className={`absolute inset-0 border border-indigo-500/10 rounded-[2rem] pointer-events-none transition-colors duration-700 z-40`} />
            )}
          </>
        )}
      </div>

      {/* Floating Error UI */}
      {error && (
        <div className="absolute top-8 left-1/2 -translate-x-1/2 z-50 bg-white border border-red-100 text-red-600 px-6 py-4 rounded-2xl text-sm md:text-base flex items-center gap-3 shadow-[0_12px_40px_-10px_rgba(239,68,68,0.15)] animate-fade-in">
          <div className="h-2 w-2 rounded-full bg-red-500 animate-pulse" />
          {error}
        </div>
      )}

      {/* Debug Logs */}
      {showDebug && logs.length > 0 && (
        <div className="absolute left-8 bottom-32 z-50 w-full max-w-md bg-white border border-slate-100 text-[11px] text-slate-500 p-5 rounded-2xl h-64 overflow-y-auto font-mono scrollbar-thin scrollbar-thumb-slate-200 scrollbar-track-transparent shadow-[0_20px_60px_-15px_rgba(0,0,0,0.1)]">
          <strong className="text-indigo-600 mb-3 block text-[10px] font-semibold tracking-widest uppercase">Console <span className="text-green-500 ml-1.5 animate-pulse">●</span></strong>
          <div className="space-y-2">
            {logs.map((log, i) => (
              <div key={i} className="hover:text-slate-800 transition-colors duration-200">
                <span className="text-slate-300 mr-2 selection:bg-slate-100">[{log.split(': ')[0]}]</span>
                {log.split(': ').slice(1).join(': ')}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Core Controls - Floating Bottom Dock (Glass Pill) */}
      {stream && (
        <div className="absolute bottom-6 md:bottom-10 left-1/2 -translate-x-1/2 z-50 animate-fade-in">
          <div className="flex gap-2 items-center p-2 rounded-full glass-pill transition-all hover:bg-white/95">
            {!isInterviewing ? (
              <Button onClick={handleStartClick} size="lg" className="h-12 px-6 text-sm rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-medium shadow-[0_4px_12px_rgba(79,70,229,0.25)] transition-all duration-300">
                <Mic className="mr-2 h-4 w-4" strokeWidth={2} />
                Connect AI
              </Button>
            ) : (
              <Button onClick={stopInterview} size="lg" variant="destructive" className="h-12 px-6 text-sm rounded-full font-medium bg-red-50 text-red-600 hover:bg-red-100 hover:text-red-700 border border-red-100 shadow-none transition-all duration-300">
                <Square className="mr-2 h-4 w-4 fill-current" />
                End Session
              </Button>
            )}

            <div className="h-6 w-[1px] bg-slate-200/60 mx-1" />

            <div className="flex gap-1">
              <Button
                onClick={toggleCamera}
                size="icon"
                variant="ghost"
                className={`h-12 w-12 rounded-full transition-colors ${!isCameraActive ? 'bg-red-50 text-red-600 hover:bg-red-100 hover:text-red-700' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/50'}`}
                title={isCameraActive ? "Turn Off Camera" : "Turn On Camera"}
              >
                {isCameraActive ? <Camera className="h-5 w-5" strokeWidth={1.5} /> : <CameraOff className="h-5 w-5" strokeWidth={1.5} />}
              </Button>

              <Button
                onClick={toggleMic}
                size="icon"
                variant="ghost"
                className={`h-12 w-12 rounded-full transition-colors ${!isMicActive ? 'bg-red-50 text-red-600 hover:bg-red-100 hover:text-red-700' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/50'}`}
                title={isMicActive ? "Mute Mic" : "Unmute Mic"}
              >
                {isMicActive ? <Mic className="h-5 w-5" strokeWidth={1.5} /> : <MicOff className="h-5 w-5" strokeWidth={1.5} />}
              </Button>
            </div>

            <div className="h-6 w-[1px] bg-slate-200/60 mx-1" />

            <Button onClick={stopMedia} size="icon" variant="ghost" className="h-12 w-12 rounded-full text-slate-400 hover:text-red-600 hover:bg-red-50 transition-all" disabled={isInterviewing} title="Disconnect Hardware">
              <RotateCcw className="h-5 w-5" strokeWidth={1.5} />
            </Button>
          </div>
        </div>
      )}
      {/* Fullscreen Warning Modal */}
      {showFullscreenWarning && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4 animate-fade-in">
          <div className="bg-white rounded-3xl p-8 max-w-md w-full shadow-[0_20px_60px_-15px_rgba(0,0,0,0.2)] border border-slate-100 flex flex-col items-center text-center animate-scale-up">
            <div className="h-16 w-16 bg-indigo-50 rounded-full flex items-center justify-center mb-6 text-indigo-600">
              <Camera size={32} strokeWidth={1.5} />
            </div>
            <h2 className="text-2xl font-bold text-slate-800 mb-3">Fullscreen Required</h2>
            <p className="text-slate-500 mb-8 leading-relaxed">
              To ensure a distraction-free environment, this AI interview must be taken in fullscreen mode. <strong className="text-slate-700 font-medium">Exiting fullscreen will automatically terminate the session.</strong>
            </p>
            <div className="flex w-full gap-3">
              <Button
                variant="outline"
                className="flex-1 h-12 rounded-xl text-slate-600 border-slate-200 hover:bg-slate-50"
                onClick={() => setShowFullscreenWarning(false)}
              >
                Cancel
              </Button>
              <Button
                onClick={confirmAndStartInterview}
                className="flex-1 h-12 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-md shadow-indigo-200 flex items-center justify-center gap-2"
              >
                Start Session
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
