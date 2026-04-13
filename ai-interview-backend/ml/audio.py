import librosa
import numpy as np
import os
import logging
import joblib
from moviepy import VideoFileClip
from sklearn.ensemble import RandomForestRegressor

logger = logging.getLogger(__name__)

MODEL_PATH = os.path.join(os.path.dirname(__file__), "audio_model.pkl")

def get_or_train_model():
    """Loads an existing RandomForest model, or trains a synthetic one if missing."""
    if os.path.exists(MODEL_PATH):
        try:
            return joblib.load(MODEL_PATH)
        except Exception as e:
            logger.error(f"Failed to load ML model, retraining... ({str(e)})")
            
    logger.info("Training new Random Forest Audio Model. Generating synthetic bounds...")
    
    X_train = []
    y_train = []
    
    np.random.seed(42)
    # Generate 1000 synthesized voice signatures covering extreme/ideal boundaries
    for _ in range(1000):
        # Normalized Features [0, 1]: [mfcc_var_norm, energy_norm, zcr_norm, speech_rate_norm, pause_penalty]
        m_var = np.random.uniform(0, 1)
        e_norm = np.random.uniform(0, 1)
        z_norm = np.random.uniform(0, 1)
        s_rate = np.random.uniform(0, 1)
        p_pen = np.random.uniform(0, 1)
        
        # Teach the ML what a standard "rule score" looks like
        b_zcr = 1.0 - abs(z_norm - 0.5)
        raw_fluency = (s_rate * 0.45) + ((1.0 - p_pen) * 0.45) + (e_norm * 0.1)
        raw_confidence = (e_norm * 0.4) + (b_zcr * 0.3) + (m_var * 0.3)
        
        # Introduce non-linear realistic variance/noise so the Forest has actual depth
        fluency = min(1.0, max(0.0, raw_fluency + np.random.normal(0, 0.08)))
        confidence = min(1.0, max(0.0, raw_confidence + np.random.normal(0, 0.08)))
        
        X_train.append([m_var, e_norm, z_norm, s_rate, p_pen])
        y_train.append([confidence * 10.0, fluency * 10.0]) # Targeted ranges 0-10
        
    model = RandomForestRegressor(n_estimators=100, max_depth=6, random_state=42)
    model.fit(X_train, y_train)
    
    try:
        joblib.dump(model, MODEL_PATH)
        logger.info(f"Model trained and saved to {MODEL_PATH}")
    except Exception as e:
        logger.warning(f"Failed to save trained audio model to disk: {str(e)}")
        
    return model

def normalize(value, min_val, max_val):
    """Scales a value linearly between 0 and 1 based on expected min/max bounds."""
    if max_val == min_val:
        return 0.0
    norm = (value - min_val) / (max_val - min_val)
    return max(0.0, min(1.0, norm))

def analyze_audio(video_path: str) -> dict:
    """
    Extracts audio from a video file and computes mathematical features using librosa.
    Returns calculated Confidence and Fluency scores.
    """
    logger.info(f"Starting Audio ML Analysis for: {video_path}")
    
    if not os.path.exists(video_path):
        raise FileNotFoundError(f"Video file not found: {video_path}")
        
    # 1. Extract audio from video
    audio_path = video_path.replace(".webm", ".wav").replace(".mp4", ".wav")
    
    try:
        clip = VideoFileClip(video_path)
        clip.audio.write_audiofile(audio_path, logger=None)
        clip.close()
    except Exception as e:
        logger.error(f"Failed to extract audio from video: {str(e)}")
        raise

    # 2. Extract mathematical acoustic features
    try:
        # Load audio using librosa (y = audio time series, sr = sample rate)
        y, sr = librosa.load(audio_path, sr=None)
        
        # A. Mel-Frequency Cepstral Coefficients Variance (Vocal Richness)
        mfcc = librosa.feature.mfcc(y=y, sr=sr, n_mfcc=13)
        mfcc_var = np.var(mfcc)
        
        # B. Root Mean Square Energy (Loudness / Power)
        rms = librosa.feature.rms(y=y)
        energy_mean = np.mean(rms)
        
        # C. Zero-Crossing Rate (Noisiness / Breathiness)
        zcr = librosa.feature.zero_crossing_rate(y)
        zcr_mean = np.mean(zcr)
        
        # D. Speech Rate and Pause Duration Computation
        non_mute_intervals = librosa.effects.split(y, top_db=20)
        
        total_duration = librosa.get_duration(y=y, sr=sr)
        speech_duration = 0
        pauses = []
        
        last_end = 0
        for interval in non_mute_intervals:
            start_time = interval[0] / sr
            end_time = interval[1] / sr
            speech_duration += (end_time - start_time)
            
            if last_end > 0 and start_time > last_end:
                pauses.append(start_time - last_end)
            last_end = end_time
            
        speech_rate = speech_duration / total_duration if total_duration > 0 else 0
        
        # Pause Penalty Calculation
        num_pauses = len(pauses)
        avg_pause = np.mean(pauses) if num_pauses > 0 else 0
        pause_penalty = min(1.0, avg_pause / 1.5) # Threshold of 1.5s
        
        # 3. Normalized Feature Scoring Engine (Scale 0.0 to 10.0)
        
        # Normalize core features to 0-1 based on standard human voice thresholds
        energy_norm = normalize(energy_mean, 0.01, 0.1)
        zcr_norm = normalize(zcr_mean, 0.05, 0.25)
        speech_rate_norm = normalize(speech_rate, 0.3, 0.8) # Humans speak ~30%-80% of total time
        mfcc_var_norm = normalize(mfcc_var, 500.0, 3000.0)
        
        # Optimal ZCR is mid-range, heavily penalize extreme highs (static) or lows (silence)
        balanced_zcr_score = 1.0 - abs(zcr_norm - 0.5)
        
        # SCORING FORMULAS
        # Fluency: Depends on speech continuity, few long pauses, and decent energy
        fluency_raw = (speech_rate_norm * 0.45) + ((1.0 - pause_penalty) * 0.45) + (energy_norm * 0.1)
        rule_fluency = fluency_raw * 10.0
        
        # Confidence: Depends on vocal power/strength, stability (zcr), and richness (mfcc)
        confidence_raw = (energy_norm * 0.4) + (balanced_zcr_score * 0.3) + (mfcc_var_norm * 0.3)
        rule_confidence = confidence_raw * 10.0

        # --- STEP 2: HYBRID ML FORECAST ---
        # Feature Vector (Normalized for generic ML input)
        feature_vector = np.array([[mfcc_var_norm, energy_norm, zcr_norm, speech_rate_norm, pause_penalty]])
        
        # Instantiate/Load the robust ML regressor to make a hardware-accelerated decision
        ml_model = get_or_train_model()
        ml_prediction = ml_model.predict(feature_vector)[0]
        ml_confidence_score = ml_prediction[0]
        ml_fluency_score = ml_prediction[1]
        
        # Mathematical weight reduction logic
        final_confidence = (0.6 * rule_confidence) + (0.4 * ml_confidence_score)
        final_fluency = (0.6 * rule_fluency) + (0.4 * ml_fluency_score)
        
        # Bound clamps to strictly [0.0 - 10.0]
        confidence = min(10.0, max(0.0, final_confidence))
        fluency = min(10.0, max(0.0, final_fluency))

        # Cleanup temporary audio extraction file
        if os.path.exists(audio_path):
            os.remove(audio_path)
            
        logger.info(f"Audio ML Complete: Confidence={confidence:.2f}, Fluency={fluency:.2f}")

        return {
            "confidence_score": round(float(confidence), 2),
            "fluency_score": round(float(fluency), 2)
        }
        
    except Exception as e:
        logger.error(f"Mathematical Voice Analysis failed: {str(e)}")
        # If extraction fails (e.g. empty file), return base scores
        if os.path.exists(audio_path):
            os.remove(audio_path)
        return {
            "confidence_score": 0.0,
            "fluency_score": 0.0
        }
