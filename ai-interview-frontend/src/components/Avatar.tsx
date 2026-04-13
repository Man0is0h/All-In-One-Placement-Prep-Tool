"use client";

import React, { useRef, useEffect } from 'react';
import { useFrame, useGraph } from '@react-three/fiber';
import { useGLTF, Environment } from '@react-three/drei';
import * as THREE from 'three';

// IMPORTANT: ReadyPlayerMe shut down its public APIs in Jan 2026.
// To use your own female avatar, you must download an ARKit-compatible .glb file 
// (e.g., from Avaturn, VRoid Studio, or Sketchfab) and place it in the 
// `public/` folder of this Next.js project and name it `avatar.glb`.
const AVATAR_URL = '/avatar.glb';

export function Avatar({ analyser }: { analyser: AnalyserNode | null }) {
  const { scene } = useGLTF(AVATAR_URL);
  const { nodes } = useGraph(scene);
  const dataArrayRef = useRef<Uint8Array | null>(null);

  // Animation State Refs
  const blinkTimerRef = useRef(0);
  const isBlinkingRef = useRef(false);
  const headRef = useRef<THREE.Bone | null>(null);
  const neckRef = useRef<THREE.Bone | null>(null);

  useEffect(() => {
    if (analyser) {
      dataArrayRef.current = new Uint8Array(analyser.frequencyBinCount);
    } else {
      dataArrayRef.current = null;
    }
  }, [analyser]);

  useEffect(() => {
    // Traverse the 3D model hierarchy to customize its appearance
    scene.traverse((node) => {
      if ((node as THREE.Bone).isBone) {
        if (node.name === 'Head') headRef.current = node as THREE.Bone;
        if (node.name === 'Neck') neckRef.current = node as THREE.Bone;
      }
      
      // Mesh/Material Overrides
      if ((node as THREE.Mesh).isMesh) {
        const mesh = node as THREE.Mesh;
        const name = mesh.name.toLowerCase();
        
        // 1. Remove Sunglasses
        if (name.includes('glass')) {
          mesh.visible = false;
        }
        
        // 2. Make Coat, Hair, and Skin non-glossy (Matte look)
        if (mesh.material) {
          const mat = mesh.material as THREE.MeshStandardMaterial;
          const matName = mat.name ? mat.name.toLowerCase() : '';

          // Preserve glossiness ONLY on eyes and teeth for realism
          const isEyeOrTeeth = name.includes('eye') || name.includes('cornea') || matName.includes('eye') || name.includes('teeth');

          if (!isEyeOrTeeth) {
            mat.roughness = 1.0;    // 100% Matte
            mat.metalness = 0.0;    // 0% Metallic
            mat.envMapIntensity = 0.3; // Reduce the HDRI reflection strength
            
            // Delete baked textures that might override our custom roughness
            if (mat.roughnessMap) mat.roughnessMap = null;
            if (mat.metalnessMap) mat.metalnessMap = null;
            
            mat.needsUpdate = true; // Force Three.js to recompile the shader
          }
        }
      }
    });
  }, [scene]);

  useFrame(() => {
    const time = performance.now();

    // 1. Procedural Blinking
    if (!isBlinkingRef.current && time > blinkTimerRef.current) {
      isBlinkingRef.current = true;
      setTimeout(() => {
        isBlinkingRef.current = false;
        // Schedule next blink between 2s and 6s from now
        blinkTimerRef.current = performance.now() + 2000 + Math.random() * 4000;
      }, 150); // fast 150ms blink
    }
    const blinkTarget = isBlinkingRef.current ? 1 : 0;

    // 2. Procedural Head Sway (Breathing / Listening feel)
    if (headRef.current && neckRef.current) {
      const t = time / 2000;
      // Gentle figure-8 sway
      const targetRotX = Math.sin(t) * 0.02;
      const targetRotY = Math.sin(t * 0.8) * 0.04;
      const targetRotZ = Math.sin(t * 1.2) * 0.015;
      
      headRef.current.rotation.x = THREE.MathUtils.lerp(headRef.current.rotation.x, targetRotX, 0.05);
      headRef.current.rotation.y = THREE.MathUtils.lerp(headRef.current.rotation.y, targetRotY, 0.05);
      neckRef.current.rotation.z = THREE.MathUtils.lerp(neckRef.current.rotation.z, targetRotZ, 0.05);
    }

    // 3. Audio Reactivity (Lip Sync + Eyebrow Expressions)
    if (analyser && dataArrayRef.current) {
      analyser.getByteFrequencyData(dataArrayRef.current as any);
      
      const length = dataArrayRef.current.length;
      let lowF = 0, midF = 0, highF = 0;
      
      const third = Math.floor(length / 3);
      for (let i = 0; i < third; i++) lowF += dataArrayRef.current[i];
      for (let i = third; i < third * 2; i++) midF += dataArrayRef.current[i];
      for (let i = third * 2; i < length; i++) highF += dataArrayRef.current[i];
      
      lowF /= third;
      midF /= third;
      highF /= (length - (third * 2));
      
      // Smoothed Visemes (Dialed down heavily for natural, less-exaggerated look)
      const jawVal = Math.min(Math.max((midF - 15) / 80, 0), 1) * 0.25;
      const puckerVal = Math.min(Math.max((lowF - 15) / 90, 0), 1) * 0.35;
      const stretchVal = Math.min(Math.max((highF - 5) / 60, 0), 1) * 0.15;

      // Emotion Expression: Raise eyebrows slightly when speaking loud/mid frequencies
      const browVal = Math.min(Math.max((midF - 30) / 70, 0), 1) * 0.6;

      Object.keys(nodes).forEach((key) => {
        const node = nodes[key] as THREE.Mesh;
        if (node.morphTargetDictionary && node.morphTargetInfluences) {
          const dict = node.morphTargetDictionary;
          const inf = node.morphTargetInfluences;

          // Lips
          if (dict['jawOpen'] !== undefined) inf[dict['jawOpen']] = THREE.MathUtils.lerp(inf[dict['jawOpen']], jawVal, 0.25);
          if (dict['mouthPucker'] !== undefined) inf[dict['mouthPucker']] = THREE.MathUtils.lerp(inf[dict['mouthPucker']], puckerVal, 0.25);
          if (dict['mouthFunnel'] !== undefined) inf[dict['mouthFunnel']] = THREE.MathUtils.lerp(inf[dict['mouthFunnel']], puckerVal * 0.8, 0.25);
          if (dict['mouthStretchLeft'] !== undefined) inf[dict['mouthStretchLeft']] = THREE.MathUtils.lerp(inf[dict['mouthStretchLeft']], stretchVal, 0.25);
          if (dict['mouthStretchRight'] !== undefined) inf[dict['mouthStretchRight']] = THREE.MathUtils.lerp(inf[dict['mouthStretchRight']], stretchVal, 0.25);
          
          // Brows
          if (dict['browInnerUp'] !== undefined) inf[dict['browInnerUp']] = THREE.MathUtils.lerp(inf[dict['browInnerUp']], browVal, 0.1);

          // Blinking
          if (dict['eyeBlinkLeft'] !== undefined) inf[dict['eyeBlinkLeft']] = THREE.MathUtils.lerp(inf[dict['eyeBlinkLeft']], blinkTarget, 0.5);
          if (dict['eyeBlinkRight'] !== undefined) inf[dict['eyeBlinkRight']] = THREE.MathUtils.lerp(inf[dict['eyeBlinkRight']], blinkTarget, 0.5);
        }
      });
    } else {
       // Close jaw and settle expressions gently when silent
       Object.keys(nodes).forEach((key) => {
        const node = nodes[key] as THREE.Mesh;
        if (node.morphTargetDictionary && node.morphTargetInfluences) {
          const dict = node.morphTargetDictionary;
          const inf = node.morphTargetInfluences;

          if (dict['jawOpen'] !== undefined) inf[dict['jawOpen']] = THREE.MathUtils.lerp(inf[dict['jawOpen']], 0, 0.15);
          if (dict['mouthPucker'] !== undefined) inf[dict['mouthPucker']] = THREE.MathUtils.lerp(inf[dict['mouthPucker']], 0, 0.15);
          if (dict['mouthFunnel'] !== undefined) inf[dict['mouthFunnel']] = THREE.MathUtils.lerp(inf[dict['mouthFunnel']], 0, 0.15);
          if (dict['mouthStretchLeft'] !== undefined) inf[dict['mouthStretchLeft']] = THREE.MathUtils.lerp(inf[dict['mouthStretchLeft']], 0, 0.15);
          if (dict['mouthStretchRight'] !== undefined) inf[dict['mouthStretchRight']] = THREE.MathUtils.lerp(inf[dict['mouthStretchRight']], 0, 0.15);
          if (dict['browInnerUp'] !== undefined) inf[dict['browInnerUp']] = THREE.MathUtils.lerp(inf[dict['browInnerUp']], 0, 0.05);

          if (dict['eyeBlinkLeft'] !== undefined) inf[dict['eyeBlinkLeft']] = THREE.MathUtils.lerp(inf[dict['eyeBlinkLeft']], blinkTarget, 0.5);
          if (dict['eyeBlinkRight'] !== undefined) inf[dict['eyeBlinkRight']] = THREE.MathUtils.lerp(inf[dict['eyeBlinkRight']], blinkTarget, 0.5);
        }
      });
    }
  });

  return (
    <>
      {/* 4. Photorealistic Environment Background (Crisp Corporate Lobby) */}
      <Environment preset="lobby" background blur={0} />
      
      <primitive 
        object={scene} 
        scale={3.6} 
        position={[0, -5.5, 0]} 
      />
    </>
  );
}

useGLTF.preload(AVATAR_URL);
