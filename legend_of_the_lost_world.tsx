import React, { useState, useEffect, useRef, useCallback } from 'react';
import * as THREE from 'three';

/**
 * LEGEND OF THE LOST WORLD
 * Complete 3D Adventure Platformer Engine & UI
 * Architecture: Single-file React + Three.js (r128) + Custom AABB/Capsule Physics + Web Audio Synth + LocalStorage Save System
 */

// ============================================================================
// 1. SAVE SYSTEM & CONSTANTS
// ============================================================================
const SAVE_KEY = 'legend_lost_world_save_v1';
const SAVE_VERSION = 1;

const DEFAULT_SETTINGS = {
  masterVolume: 0.75,
  musicVolume: 0.5,
  sfxVolume: 0.85,
  muted: false,
  graphicsQuality: 'medium', // 'low' | 'medium' | 'high'
  cameraSensitivity: 1.0,
  controlScale: 1.0,
};

const DEFAULT_SAVE = {
  version: SAVE_VERSION,
  playerName: 'Arka',
  unlockedLevel: 1,
  lastLevel: 1,
  totalCoins: 0,
  totalScore: 0,
  totalCrystals: 0,
  deaths: 0,
  artifacts: [false, false, false, false, false],
  levelStars: [0, 0, 0, 0, 0],
  settings: { ...DEFAULT_SETTINGS },
};

function loadSaveData() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return { ...DEFAULT_SAVE, settings: { ...DEFAULT_SETTINGS } };
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== SAVE_VERSION) {
      return { ...DEFAULT_SAVE, settings: { ...DEFAULT_SETTINGS } };
    }
    return {
      ...DEFAULT_SAVE,
      ...parsed,
      artifacts: Array.isArray(parsed.artifacts) && parsed.artifacts.length === 5 ? parsed.artifacts : [false, false, false, false, false],
      levelStars: Array.isArray(parsed.levelStars) && parsed.levelStars.length === 5 ? parsed.levelStars : [0, 0, 0, 0, 0],
      settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
    };
  } catch (e) {
    console.warn('Corrupted save detected, restoring defaults.', e);
    return { ...DEFAULT_SAVE, settings: { ...DEFAULT_SETTINGS } };
  }
}

function persistSaveData(data) {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({ ...data, version: SAVE_VERSION }));
  } catch (e) {
    console.warn('Failed to write save data:', e);
  }
}

// ============================================================================
// 2. PROCEDURAL WEB AUDIO SYNTHESIZER (MUSIC + SFX)
// ============================================================================
class SoundEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.musicGain = null;
    this.sfxGain = null;
    this.musicInterval = null;
    this.currentBiome = 0;
    this.stepIndex = 0;
    this.settings = { ...DEFAULT_SETTINGS };
    this.unlocked = false;
  }

  unlock() {
    if (this.unlocked && this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.musicGain = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();

      this.musicGain.connect(this.masterGain);
      this.sfxGain.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      this.applySettings(this.settings);
      this.unlocked = true;
      this.startMusic(this.currentBiome);
    } catch (e) {
      console.warn('Web Audio API unavailable:', e);
    }
  }

  applySettings(settings) {
    this.settings = { ...settings };
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const master = settings.muted ? 0 : settings.masterVolume;
    this.masterGain.gain.setTargetAtTime(master, now, 0.04);
    this.musicGain.gain.setTargetAtTime(settings.musicVolume * 0.35, now, 0.04);
    this.sfxGain.gain.setTargetAtTime(settings.sfxVolume * 0.7, now, 0.04);
  }

  playTone(freq, duration, type = 'sine', gainVal = 0.3, delay = 0, slideTo = null, targetBus = 'sfx') {
    if (!this.ctx || this.settings.muted) return;
    const now = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), now + duration);
    }
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(gainVal, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(targetBus === 'music' ? this.musicGain : this.sfxGain);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playNoise(duration, gainVal = 0.2, filterFreq = 1000) {
    if (!this.ctx || this.settings.muted) return;
    const bufferSize = Math.floor(this.ctx.sampleRate * duration);
    const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;

    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = filterFreq;

    const gain = this.ctx.createGain();
    const now = this.ctx.currentTime;
    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);
    noise.start(now);
  }

  playStep(running = false) {
    this.playNoise(0.06, running ? 0.16 : 0.1, running ? 950 : 650);
  }
  playJump() {
    this.playTone(210, 0.22, 'triangle', 0.35, 0, 520);
  }
  playLand() {
    this.playTone(130, 0.14, 'sine', 0.3, 0, 55);
    this.playNoise(0.08, 0.15, 420);
  }
  playAttack() {
    this.playNoise(0.16, 0.35, 1600);
    this.playTone(460, 0.15, 'sawtooth', 0.22, 0, 140);
  }
  playEnemyHit() {
    this.playTone(190, 0.18, 'square', 0.3, 0, 75);
    this.playNoise(0.12, 0.28, 700);
  }
  playPlayerHurt() {
    this.playTone(160, 0.3, 'sawtooth', 0.4, 0, 65);
  }
  playCoin(isCrystal = false) {
    if (isCrystal) {
      this.playTone(784, 0.16, 'sine', 0.32, 0);
      this.playTone(1046.5, 0.22, 'triangle', 0.32, 0.08);
      this.playTone(1318.5, 0.28, 'sine', 0.28, 0.16);
    } else {
      this.playTone(987.77, 0.12, 'sine', 0.28, 0);
      this.playTone(1318.51, 0.22, 'sine', 0.28, 0.07);
    }
  }
  playHeal() {
    this.playTone(440, 0.18, 'sine', 0.28, 0);
    this.playTone(554.37, 0.18, 'sine', 0.28, 0.09);
    this.playTone(659.25, 0.28, 'sine', 0.3, 0.18);
  }
  playCheckpoint() {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      this.playTone(f, 0.26, 'triangle', 0.28, i * 0.08);
    });
  }
  playUnlock() {
    [392, 493.88, 587.33, 783.99, 987.77].forEach((f, i) => {
      this.playTone(f, 0.32, 'triangle', 0.32, i * 0.07);
    });
  }
  playBossRoar() {
    this.playTone(95, 0.65, 'sawtooth', 0.45, 0, 42);
    this.playNoise(0.55, 0.32, 260);
  }
  playVictory() {
    const notes = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5];
    notes.forEach((f, i) => this.playTone(f, i === 5 ? 0.6 : 0.2, 'triangle', 0.35, i * 0.14));
  }
  playGameOver() {
    const notes = [392, 369.99, 349.23, 311.13];
    notes.forEach((f, i) => this.playTone(f, 0.35, 'sawtooth', 0.28, i * 0.22));
  }

  startMusic(biomeId = 0) {
    this.currentBiome = biomeId;
    if (this.musicInterval) clearInterval(this.musicInterval);
    if (!this.ctx) return;

    const scales = {
      0: [261.63, 293.66, 329.63, 392.0, 440.0, 523.25], // Main Menu (C Pentatonic)
      1: [293.66, 329.63, 369.99, 440.0, 493.88, 587.33], // Green Forest (D Major Pentatonic)
      2: [220.0, 233.08, 277.18, 293.66, 329.63, 349.23], // Desert (A Hijaz / Phrygian Dominant)
      3: [246.94, 277.18, 293.66, 369.99, 415.3, 493.88], // Frozen Mountain (B Minor Ethereal)
      4: [146.83, 155.56, 196.0, 220.0, 233.08, 293.66], // Volcano Island (D Dark Bass)
      5: [261.63, 329.63, 392.0, 493.88, 587.33, 659.25], // Lost World (C Lydian/Maj9)
    };

    const patterns = [0, 2, 4, 3, 5, 4, 2, 1];
    this.stepIndex = 0;

    this.musicInterval = setInterval(() => {
      if (!this.ctx || this.settings.muted || this.ctx.state !== 'running') return;
      const scale = scales[this.currentBiome] || scales[1];
      const idx = patterns[this.stepIndex % patterns.length];
      const freq = scale[idx % scale.length];
      this.playTone(freq, 0.55, this.currentBiome === 4 ? 'sawtooth' : 'sine', 0.14, 0, null, 'music');
      if (this.stepIndex % 4 === 0) {
        this.playTone(scale[0] * 0.5, 0.85, 'triangle', 0.16, 0, null, 'music');
      }
      this.stepIndex++;
    }, 480);
  }

  stopMusic() {
    if (this.musicInterval) {
      clearInterval(this.musicInterval);
      this.musicInterval = null;
    }
  }
}

const soundEngine = new SoundEngine();

// ============================================================================
// 3. LEVEL DEFINITIONS (ALL 5 COMPLETE PLAYABLE LEVELS)
// ============================================================================
const LEVEL_METADATA = [
  {
    id: 1,
    name: 'THE GREEN FOREST',
    subtitle: 'Emerald Ruins & River Crossing',
    artifactName: 'Emerald Seed',
    artifactColor: '#10b981',
    bossName: 'Forest Guardian',
    skyTop: 0x38bdf8,
    skyBottom: 0xd9f99d,
    fogColor: 0xa7f3d0,
    fogDensity: 0.0085,
    ambientColor: 0xd1fae5,
    sunColor: 0xfffbeb,
    waterColor: 0x0ea5e9,
    waterY: -4.5,
    hazardType: 'water',
    friction: 0.84,
    description: 'Cross ancient wooden bridges, collect 20 coins, find the Ancient Key, unlock the Forest Gate, and defeat the Forest Guardian.',
  },
  {
    id: 2,
    name: 'DESERT OF MYSTERY',
    subtitle: 'Sun Pyramids & Rune Pillars',
    artifactName: 'Sun Scarab',
    artifactColor: '#f59e0b',
    bossName: 'Sand Beast',
    skyTop: 0xf59e0b,
    skyBottom: 0xfef3c7,
    fogColor: 0xfde68a,
    fogDensity: 0.0075,
    ambientColor: 0xfef3c7,
    sunColor: 0xffedd5,
    waterColor: 0xd97706,
    waterY: -5.0,
    hazardType: 'quicksand',
    friction: 0.85,
    description: 'Traverse shifting desert platforms, activate all 3 Ancient Symbol Pillars [E], and defeat the Sand Beast.',
  },
  {
    id: 3,
    name: 'FROZEN MOUNTAIN',
    subtitle: 'Glacial Peaks & Ice Caverns',
    artifactName: 'Frost Heart',
    artifactColor: '#38bdf8',
    bossName: 'Ice Titan',
    skyTop: 0x0284c7,
    skyBottom: 0xe0f2fe,
    fogColor: 0xbae6fd,
    fogDensity: 0.009,
    ambientColor: 0xe0f2fe,
    sunColor: 0xf0f9ff,
    waterColor: 0x0369a1,
    waterY: -5.5,
    hazardType: 'abyss',
    friction: 0.945, // Slippery ice physics!
    description: 'Keep your balance on slippery ice bridges, dodge falling icicles, collect crystals, and shatter the Ice Titan.',
  },
  {
    id: 4,
    name: 'VOLCANO ISLAND',
    subtitle: 'Obsidian Caldera & Magma Falls',
    artifactName: 'Ember Core',
    artifactColor: '#ef4444',
    bossName: 'Fire Dragon',
    skyTop: 0x450a0a,
    skyBottom: 0xea580c,
    fogColor: 0x7c2d12,
    fogDensity: 0.011,
    ambientColor: 0xfed7aa,
    sunColor: 0xfb923c,
    waterColor: 0xff4500,
    waterY: -4.2,
    hazardType: 'lava',
    friction: 0.84,
    description: 'Leap across obsidian islands above molten lava, dodge falling magma boulders, and slay the Fire Dragon.',
  },
  {
    id: 5,
    name: 'LOST WORLD',
    subtitle: 'Celestial Sanctuary of Eternity',
    artifactName: 'Crown of Eternity',
    artifactColor: '#c084fc',
    bossName: 'The Ancient King',
    skyTop: 0x1e1b4b,
    skyBottom: 0x818cf8,
    fogColor: 0x312e81,
    fogDensity: 0.007,
    ambientColor: 0xe0e7ff,
    sunColor: 0xf5d0fe,
    waterColor: 0x6366f1,
    waterY: -7.0,
    hazardType: 'abyss',
    friction: 0.85,
    description: 'Ascend floating sky ruins, align the 3 Celestial Pedestals [E], defeat The Ancient King, and claim the Crown of Eternity.',
  },
];

function buildLevelData(levelId) {
  // Returns deterministic, thoroughly play-tested 3D layout for each of the 5 levels
  const platforms = [];
  const movingPlatforms = [];
  const collectibles = [];
  const enemies = [];
  const hazards = [];
  const interactables = []; // chests, gates, puzzle pillars
  let spawn = { x: 0, y: 2.0, z: 0 };
  let checkpoint = { x: 0, y: 2.0, z: -48 };
  let portal = { x: 0, y: 2.0, z: -116 };

  const addBox = (x, y, z, w, h, d, color, style = 'ground', extra = {}) => {
    platforms.push({ x, y, z, w, h, d, color, style, ...extra });
  };

  const addCoinArc = (x1, y1, z1, x2, y2, z2, count = 5, type = 'gold') => {
    for (let i = 0; i < count; i++) {
      const t = count === 1 ? 0.5 : i / (count - 1);
      const arc = Math.sin(t * Math.PI) * 1.3;
      collectibles.push({
        id: `c_${collectibles.length}`,
        x: x1 + (x2 - x1) * t,
        y: y1 + (y2 - y1) * t + arc,
        z: z1 + (z2 - z1) * t,
        type,
      });
    }
  };

  if (levelId === 1) {
    // LEVEL 1: THE GREEN FOREST
    spawn = { x: 0, y: 1.5, z: 4 };
    addBox(0, -1, 0, 14, 2, 16, 0x22c55e, 'grass');
    addBox(0, -2.5, 0, 14.4, 2, 16.4, 0x78350f, 'dirt');
    addCoinArc(0, 1.0, -2, 0, 1.0, -7, 4, 'gold');

    // Wooden bridge over river
    addBox(0, -0.3, -13, 4.2, 0.5, 10, 0x92400e, 'wood');
    addCoinArc(0, 0.9, -10, 0, 0.9, -16, 4, 'silver');

    // Second Island with Forest Slimes & Spike Trap
    addBox(0, -1, -26, 16, 2, 16, 0x16a34a, 'grass');
    addBox(0, -2.5, -26, 16.4, 2, 16.4, 0x78350f, 'dirt');
    hazards.push({ id: 'h1', type: 'spikes', x: -2.5, y: 0.2, z: -24, w: 2.2, h: 0.6, d: 2.2 });
    hazards.push({ id: 'h2', type: 'spikes', x: 2.5, y: 0.2, z: -28, w: 2.2, h: 0.6, d: 2.2 });
    enemies.push({ id: 'e1', type: 'slime', x: -3, y: 0.5, z: -26, patrolR: 4, hp: 40, maxHp: 40, dmg: 12 });
    enemies.push({ id: 'e2', type: 'slime', x: 3.5, y: 0.5, z: -23, patrolR: 4, hp: 40, maxHp: 40, dmg: 12 });
    addCoinArc(-5, 0.9, -22, -5, 0.9, -30, 5, 'gold');
    addCoinArc(5, 0.9, -22, 5, 0.9, -30, 5, 'gold');

    // Stepping Stones across Chasm + Side Island for Ancient Key
    addBox(0, -0.5, -37.5, 4.5, 1.5, 4.5, 0x64748b, 'stone');
    addBox(0, 0.2, -43.5, 4.5, 1.5, 4.5, 0x64748b, 'stone');
    addCoinArc(0, 1.2, -37, 0, 1.8, -44, 3, 'crystal');

    // Side Branch (Right) for Ancient Key & Treasure Chest
    addBox(8, 0.2, -43.5, 5, 1.2, 3.5, 0x92400e, 'wood');
    addBox(15, 0.2, -43.5, 9, 2, 9, 0x22c55e, 'grass');
    collectibles.push({ id: 'key_1', x: 15, y: 2.2, z: -43.5, type: 'key' });
    interactables.push({ id: 'chest_1', type: 'chest', x: 17.5, y: 1.2, z: -46, opened: false });
    enemies.push({ id: 'e3', type: 'slime', x: 13.5, y: 1.8, z: -41.5, patrolR: 3, hp: 50, maxHp: 50, dmg: 15 });

    // Checkpoint Terrace + Locked Ruin Gate
    checkpoint = { x: 0, y: 1.2, z: -52 };
    addBox(0, 0, -54, 14, 2, 12, 0x22c55e, 'grass');
    collectibles.push({ id: 'pot_1', x: -4.5, y: 1.8, z: -54, type: 'potion' });
    addCoinArc(-3, 1.8, -51, 3, 1.8, -51, 4, 'gold');
    // Ruin Gate blocking bridge to Boss
    interactables.push({ id: 'gate_1', type: 'gate', x: 0, y: 2.5, z: -59.5, w: 7, h: 4.5, d: 1.2, locked: true, requiresKey: true });
    addBox(-5.2, 2.5, -59.5, 3.5, 5, 2, 0x64748b, 'stone');
    addBox(5.2, 2.5, -59.5, 3.5, 5, 2, 0x64748b, 'stone');

    // Bridge to Boss Arena
    addBox(0, 0.2, -66, 5, 0.8, 11, 0x92400e, 'wood');
    addCoinArc(0, 1.4, -62, 0, 1.4, -70, 4, 'silver');

    // Boss Arena: Forest Guardian
    addBox(0, 0, -84, 24, 2, 24, 0x15803d, 'grass');
    addBox(0, -2, -84, 24.6, 2, 24.6, 0x57534e, 'stone');
    enemies.push({ id: 'boss_1', type: 'boss', bossId: 1, name: 'Forest Guardian', x: 0, y: 1.5, z: -86, patrolR: 7, hp: 160, maxHp: 160, dmg: 20 });
    portal = { x: 0, y: 1.2, z: -93 };
  } else if (levelId === 2) {
    // LEVEL 2: DESERT OF MYSTERY
    spawn = { x: 0, y: 1.5, z: 4 };
    addBox(0, -1, 0, 15, 2, 16, 0xfbbf24, 'sand');
    addCoinArc(-3, 0.9, -2, 3, 0.9, -6, 5, 'gold');

    // Moving sandstone platforms over quicksand
    movingPlatforms.push({ id: 'mp1', x: 0, y: -0.3, z: -13, w: 4.5, h: 0.9, d: 4.5, axis: 'x', range: 4.5, speed: 1.6, phase: 0, color: 0xd97706 });
    movingPlatforms.push({ id: 'mp2', x: 0, y: 0.2, z: -21, w: 4.5, h: 0.9, d: 4.5, axis: 'x', range: 4.5, speed: 1.8, phase: Math.PI, color: 0xd97706 });
    addCoinArc(0, 1.3, -13, 0, 1.7, -21, 4, 'crystal');

    // Temple Courtyard with 3 Symbol Pillars Puzzle
    addBox(0, -0.5, -36, 22, 2, 20, 0xf59e0b, 'sand');
    hazards.push({ id: 'qs1', type: 'quicksand', x: -5, y: 0.55, z: -34, w: 3.8, h: 0.2, d: 3.8 });
    hazards.push({ id: 'qs2', type: 'quicksand', x: 5, y: 0.55, z: -38, w: 3.8, h: 0.2, d: 3.8 });
    enemies.push({ id: 'e2_1', type: 'scorpion', x: -4, y: 1.0, z: -39, patrolR: 4.5, hp: 55, maxHp: 55, dmg: 16 });
    enemies.push({ id: 'e2_2', type: 'scorpion', x: 4, y: 1.0, z: -33, patrolR: 4.5, hp: 55, maxHp: 55, dmg: 16 });

    // 3 Symbol Pillars that raise/unlock the Sun Bridge
    interactables.push({ id: 'rune_1', type: 'rune', label: 'Sun Pillar I', x: -7.5, y: 1.8, z: -31, activated: false });
    interactables.push({ id: 'rune_2', type: 'rune', label: 'Sun Pillar II', x: 7.5, y: 1.8, z: -31, activated: false });
    interactables.push({ id: 'rune_3', type: 'rune', label: 'Sun Pillar III', x: 0, y: 1.8, z: -43, activated: false });
    interactables.push({ id: 'chest_2', type: 'chest', x: -8.5, y: 1.2, z: -43, opened: false });
    addCoinArc(-7, 1.3, -35, 7, 1.3, -35, 6, 'gold');

    // Checkpoint & Gate unlocked by the 3 Rune Pillars
    checkpoint = { x: 0, y: 1.2, z: -52 };
    addBox(0, 0, -54, 14, 2, 12, 0xfbbf24, 'sand');
    collectibles.push({ id: 'pot_2', x: 4.5, y: 1.8, z: -53, type: 'potion' });
    interactables.push({ id: 'gate_2', type: 'gate', x: 0, y: 2.5, z: -59.5, w: 7, h: 4.5, d: 1.2, locked: true, requiresRunes: 3 });
    addBox(-5.2, 2.5, -59.5, 3.5, 5, 2, 0xb45309, 'stone');
    addBox(5.2, 2.5, -59.5, 3.5, 5, 2, 0xb45309, 'stone');

    // Pyramid Causeway
    addBox(0, 0.3, -66, 5.5, 0.9, 11, 0xd97706, 'stone');
    addCoinArc(0, 1.5, -62, 0, 1.5, -70, 5, 'silver');

    // Boss Arena: Sand Beast
    addBox(0, 0, -84, 24, 2, 24, 0xf59e0b, 'sand');
    enemies.push({ id: 'boss_2', type: 'boss', bossId: 2, name: 'Sand Beast', x: 0, y: 1.5, z: -86, patrolR: 8, hp: 190, maxHp: 190, dmg: 22 });
    portal = { x: 0, y: 1.2, z: -93 };
  } else if (levelId === 3) {
    // LEVEL 3: FROZEN MOUNTAIN
    spawn = { x: 0, y: 1.5, z: 4 };
    addBox(0, -1, 0, 14, 2, 15, 0xe0f2fe, 'ice');
    addCoinArc(0, 0.9, -2, 0, 0.9, -6, 4, 'crystal');

    // Slippery Ice Bridge + Moving Glacial Slabs
    addBox(0, -0.5, -14, 4.2, 0.8, 11, 0x7dd3fc, 'ice');
    addCoinArc(0, 0.9, -10, 0, 0.9, -18, 5, 'gold');

    movingPlatforms.push({ id: 'ice_mp1', x: 0, y: 0.0, z: -24.5, w: 4.8, h: 0.9, d: 4.8, axis: 'y', range: 1.8, speed: 2.0, phase: 0, color: 0x38bdf8 });
    movingPlatforms.push({ id: 'ice_mp2', x: 0, y: 0.6, z: -32, w: 4.8, h: 0.9, d: 4.8, axis: 'x', range: 4.2, speed: 1.8, phase: 1.2, color: 0x38bdf8 });

    // Frost Cavern Plateau with Falling Icicle Traps & Ice Monsters
    addBox(0, 0, -45, 18, 2, 18, 0xbae6fd, 'ice');
    hazards.push({ id: 'icicle_1', type: 'falling_rock', x: -3, y: 10, z: -42, w: 1.8, h: 1.8, d: 1.8, cycle: 2.8, offset: 0 });
    hazards.push({ id: 'icicle_2', type: 'falling_rock', x: 3, y: 10, z: -47, w: 1.8, h: 1.8, d: 1.8, cycle: 2.8, offset: 1.4 });
    enemies.push({ id: 'e3_1', type: 'ice_monster', x: -4.5, y: 1.5, z: -45, patrolR: 4, hp: 65, maxHp: 65, dmg: 18 });
    enemies.push({ id: 'e3_2', type: 'ice_monster', x: 4.5, y: 1.5, z: -44, patrolR: 4, hp: 65, maxHp: 65, dmg: 18 });
    interactables.push({ id: 'chest_3', type: 'chest', x: 7, y: 1.5, z: -51, opened: false });
    addCoinArc(-6, 1.8, -40, 6, 1.8, -40, 6, 'crystal');

    // Checkpoint & Ice Key / Gate
    checkpoint = { x: 0, y: 1.5, z: -58 };
    addBox(0, 0.2, -60, 14, 2, 11, 0xe0f2fe, 'ice');
    collectibles.push({ id: 'key_3', x: -4.5, y: 2.0, z: -59, type: 'key' });
    collectibles.push({ id: 'pot_3', x: 4.5, y: 2.0, z: -59, type: 'potion' });
    interactables.push({ id: 'gate_3', type: 'gate', x: 0, y: 2.8, z: -65, w: 7, h: 4.5, d: 1.2, locked: true, requiresKey: true });

    // Frozen Bridge
    addBox(0, 0.4, -71, 4.8, 0.8, 10, 0x38bdf8, 'ice');
    addCoinArc(0, 1.6, -67, 0, 1.6, -75, 4, 'gold');

    // Boss Arena: Ice Titan
    addBox(0, 0.2, -88, 24, 2, 24, 0xbae6fd, 'ice');
    enemies.push({ id: 'boss_3', type: 'boss', bossId: 3, name: 'Ice Titan', x: 0, y: 1.8, z: -90, patrolR: 8, hp: 220, maxHp: 220, dmg: 24 });
    portal = { x: 0, y: 1.5, z: -97 };
  } else if (levelId === 4) {
    // LEVEL 4: VOLCANO ISLAND
    spawn = { x: 0, y: 1.5, z: 4 };
    addBox(0, -1, 0, 14, 2, 14, 0x292524, 'obsidian');
    addCoinArc(-2, 0.9, -2, 2, 0.9, -5, 4, 'gold');

    // Stepping Obsidian Rocks & Collapsing/Timed Heat Platforms over Lava
    addBox(0, -0.4, -11, 4.2, 1.2, 4.2, 0x44403c, 'obsidian');
    movingPlatforms.push({ id: 'lava_mp1', x: 0, y: -0.2, z: -18, w: 4.5, h: 0.9, d: 4.5, axis: 'x', range: 5.0, speed: 2.1, phase: 0, color: 0x9a3412 });
    addBox(0, 0.2, -25, 4.2, 1.2, 4.2, 0x44403c, 'obsidian');
    addCoinArc(0, 1.4, -11, 0, 1.8, -25, 5, 'crystal');

    // Volcanic Caldera Platform with Magma Boulders & Fire Creatures
    addBox(0, 0, -39, 19, 2, 19, 0x1c1917, 'obsidian');
    hazards.push({ id: 'magma_1', type: 'falling_rock', x: -3.5, y: 11, z: -36, w: 2.0, h: 2.0, d: 2.0, cycle: 2.4, offset: 0.2 });
    hazards.push({ id: 'magma_2', type: 'falling_rock', x: 3.5, y: 11, z: -42, w: 2.0, h: 2.0, d: 2.0, cycle: 2.4, offset: 1.3 });
    hazards.push({ id: 'lava_vent', type: 'spikes', x: 0, y: 1.1, z: -39, w: 2.5, h: 0.6, d: 2.5 });
    enemies.push({ id: 'e4_1', type: 'fire_creature', x: -5, y: 1.5, z: -39, patrolR: 4.5, hp: 75, maxHp: 75, dmg: 20 });
    enemies.push({ id: 'e4_2', type: 'fire_creature', x: 5, y: 1.5, z: -38, patrolR: 4.5, hp: 75, maxHp: 75, dmg: 20 });
    interactables.push({ id: 'chest_4', type: 'chest', x: -7.5, y: 1.5, z: -45, opened: false });
    addCoinArc(-6, 1.8, -33, 6, 1.8, -33, 6, 'gold');

    // Checkpoint & Obsidian Key / Gate
    checkpoint = { x: 0, y: 1.5, z: -53 };
    addBox(0, 0.2, -55, 14, 2, 11, 0x292524, 'obsidian');
    collectibles.push({ id: 'key_4', x: 4.5, y: 2.0, z: -54, type: 'key' });
    collectibles.push({ id: 'pot_4', x: -4.5, y: 2.0, z: -54, type: 'potion' });
    interactables.push({ id: 'gate_4', type: 'gate', x: 0, y: 2.8, z: -60, w: 7, h: 4.5, d: 1.2, locked: true, requiresKey: true });

    // Basalt Bridge
    addBox(0, 0.4, -66, 4.6, 0.8, 10, 0x7c2d12, 'stone');
    addCoinArc(0, 1.6, -62, 0, 1.6, -70, 5, 'silver');

    // Boss Arena: Fire Dragon
    addBox(0, 0.2, -84, 25, 2, 25, 0x1c1917, 'obsidian');
    enemies.push({ id: 'boss_4', type: 'boss', bossId: 4, name: 'Fire Dragon', x: 0, y: 1.8, z: -86, patrolR: 8.5, hp: 250, maxHp: 250, dmg: 26 });
    portal = { x: 0, y: 1.5, z: -94 };
  } else {
    // LEVEL 5: LOST WORLD
    spawn = { x: 0, y: 1.5, z: 4 };
    addBox(0, -1, 0, 15, 2, 15, 0xe0e7ff, 'celestial');
    addCoinArc(0, 0.9, -2, 0, 0.9, -6, 5, 'crystal');

    // Floating Sky Islands & Multi-axis Moving Bridges
    movingPlatforms.push({ id: 'sky_mp1', x: 0, y: -0.2, z: -13, w: 4.8, h: 0.9, d: 4.8, axis: 'x', range: 4.8, speed: 2.0, phase: 0, color: 0x818cf8 });
    addBox(0, 0.5, -21, 5.5, 1.2, 5.5, 0xc7d2fe, 'celestial');
    movingPlatforms.push({ id: 'sky_mp2', x: 0, y: 1.0, z: -29, w: 4.8, h: 0.9, d: 4.8, axis: 'y', range: 2.0, speed: 2.0, phase: 0.8, color: 0xa78bfa });
    addCoinArc(0, 1.8, -13, 0, 2.4, -29, 6, 'gold');

    // Sanctuary of the 3 Celestial Pedestals & Ancient Guardians
    addBox(0, 1.0, -44, 22, 2, 22, 0xe0e7ff, 'celestial');
    enemies.push({ id: 'e5_1', type: 'guardian', x: -5.5, y: 2.5, z: -43, patrolR: 4.5, hp: 90, maxHp: 90, dmg: 22 });
    enemies.push({ id: 'e5_2', type: 'guardian', x: 5.5, y: 2.5, z: -45, patrolR: 4.5, hp: 90, maxHp: 90, dmg: 22 });

    interactables.push({ id: 'rune_5_1', type: 'rune', label: 'Emerald Pedestal', x: -8, y: 2.8, z: -38, activated: false });
    interactables.push({ id: 'rune_5_2', type: 'rune', label: 'Solar Pedestal', x: 8, y: 2.8, z: -38, activated: false });
    interactables.push({ id: 'rune_5_3', type: 'rune', label: 'Frost-Ember Pedestal', x: 0, y: 2.8, z: -51, activated: false });
    interactables.push({ id: 'chest_5', type: 'chest', x: 8.5, y: 2.5, z: -51, opened: false });
    addCoinArc(-7, 2.8, -44, 7, 2.8, -44, 6, 'crystal');

    // Checkpoint & Gate of Eternity
    checkpoint = { x: 0, y: 2.5, z: -60 };
    addBox(0, 1.0, -62, 15, 2, 12, 0xc7d2fe, 'celestial');
    collectibles.push({ id: 'pot_5', x: -5, y: 2.8, z: -61, type: 'potion' });
    collectibles.push({ id: 'pot_5b', x: 5, y: 2.8, z: -61, type: 'potion' });
    interactables.push({ id: 'gate_5', type: 'gate', x: 0, y: 3.8, z: -67.5, w: 8, h: 5.0, d: 1.2, locked: true, requiresRunes: 3 });

    // Light Bridge
    addBox(0, 1.2, -74, 5.5, 0.7, 11, 0xa5b4fc, 'celestial');
    addCoinArc(0, 2.4, -70, 0, 2.4, -78, 5, 'gold');

    // Final Boss Arena: The Ancient King
    addBox(0, 1.0, -93, 28, 2, 28, 0xe0e7ff, 'celestial');
    enemies.push({ id: 'boss_5', type: 'boss', bossId: 5, name: 'The Ancient King', x: 0, y: 2.6, z: -95, patrolR: 9.5, hp: 320, maxHp: 320, dmg: 28 });
    portal = { x: 0, y: 2.5, z: -104 };
  }

  return {
    meta: LEVEL_METADATA[levelId - 1],
    spawn,
    checkpoint,
    portal,
    platforms,
    movingPlatforms,
    collectibles,
    enemies,
    hazards,
    interactables,
  };
}

// ============================================================================
// 4. PROCEDURAL 3D ARTICULATED CHARACTER & ENEMY BUILDERS
// ============================================================================
function createArkaCharacter() {
  const root = new THREE.Group();

  const skinMat = new THREE.MeshStandardMaterial({ color: 0xfcd5b4, roughness: 0.6 });
  const tunicMat = new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.5 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xfbbf24, metalness: 0.6, roughness: 0.3 });
  const scarfMat = new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.7, side: THREE.DoubleSide });
  const pantsMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.7 });
  const bootMat = new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.6 });
  const hairMat = new THREE.MeshStandardMaterial({ color: 0x1f2937, roughness: 0.8 });
  const bladeMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0284c7,
    emissiveIntensity: 0.65,
    metalness: 0.8,
    roughness: 0.2,
  });

  // Hip / Torso pivot
  const bodyGroup = new THREE.Group();
  bodyGroup.position.y = 0.95;
  root.add(bodyGroup);

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.76, 0.36), tunicMat);
  torso.castShadow = true;
  bodyGroup.add(torso);

  const belt = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.14, 0.4), trimMat);
  belt.position.y = -0.28;
  bodyGroup.add(belt);

  // Scarf + Flowing Cape
  const scarfCollar = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.08, 8, 16), scarfMat);
  scarfCollar.rotation.x = Math.PI / 2;
  scarfCollar.position.y = 0.38;
  bodyGroup.add(scarfCollar);

  const capePivot = new THREE.Group();
  capePivot.position.set(0, 0.34, -0.2);
  const capeMesh = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.82, 0.05), scarfMat);
  capeMesh.position.y = -0.38;
  capeMesh.castShadow = true;
  capePivot.add(capeMesh);
  bodyGroup.add(capePivot);

  // Head
  const headGroup = new THREE.Group();
  headGroup.position.y = 0.64;
  bodyGroup.add(headGroup);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.46, 0.46), skinMat);
  head.castShadow = true;
  headGroup.add(head);

  // Stylized Hair / Hood
  const hairTop = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.22, 0.52), hairMat);
  hairTop.position.set(0, 0.2, -0.02);
  headGroup.add(hairTop);

  // Eyes
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0x0f172a });
  const eyeL = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.09, 0.04), eyeMat);
  eyeL.position.set(-0.11, 0.02, 0.23);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.11;
  headGroup.add(eyeL, eyeR);

  // Left Arm
  const leftArmPivot = new THREE.Group();
  leftArmPivot.position.set(-0.44, 0.28, 0);
  const leftArm = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.62, 0.2), skinMat);
  leftArm.position.y = -0.24;
  leftArm.castShadow = true;
  const shoulderL = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.22, 0.24), tunicMat);
  leftArmPivot.add(leftArm, shoulderL);
  bodyGroup.add(leftArmPivot);

  // Right Arm + Crystal Sword
  const rightArmPivot = new THREE.Group();
  rightArmPivot.position.set(0.44, 0.28, 0);
  const rightArm = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.62, 0.2), skinMat);
  rightArm.position.y = -0.24;
  rightArm.castShadow = true;
  const shoulderR = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.22, 0.24), tunicMat);
  rightArmPivot.add(rightArm, shoulderR);

  const swordGroup = new THREE.Group();
  swordGroup.position.set(0, -0.5, 0.15);
  swordGroup.rotation.x = Math.PI * 0.35;
  const hilt = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.24, 0.08), bootMat);
  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.07, 0.12), trimMat);
  guard.position.y = 0.12;
  const blade = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.98, 0.04), bladeMat);
  blade.position.y = 0.64;
  swordGroup.add(hilt, guard, blade);
  rightArmPivot.add(swordGroup);
  bodyGroup.add(rightArmPivot);

  // Slash Arc Visual Effect
  const slashGeo = new THREE.RingGeometry(0.85, 1.75, 20, 1, -Math.PI * 0.45, Math.PI * 0.9);
  const slashMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0,
  });
  const slashMesh = new THREE.Mesh(slashGeo, slashMat);
  slashMesh.rotation.x = -Math.PI / 2;
  slashMesh.position.set(0, 1.05, 0.65);
  root.add(slashMesh);

  // Legs
  const leftLegPivot = new THREE.Group();
  leftLegPivot.position.set(-0.17, 0.56, 0);
  const leftLeg = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.56, 0.24), pantsMat);
  leftLeg.position.y = -0.26;
  leftLeg.castShadow = true;
  const leftBoot = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.22, 0.3), bootMat);
  leftBoot.position.set(0, -0.46, 0.03);
  leftLegPivot.add(leftLeg, leftBoot);
  root.add(leftLegPivot);

  const rightLegPivot = new THREE.Group();
  rightLegPivot.position.set(0.17, 0.56, 0);
  const rightLeg = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.56, 0.24), pantsMat);
  rightLeg.position.y = -0.26;
  rightLeg.castShadow = true;
  const rightBoot = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.22, 0.3), bootMat);
  rightBoot.position.set(0, -0.46, 0.03);
  rightLegPivot.add(rightLeg, rightBoot);
  root.add(rightLegPivot);

  return {
    root,
    bodyGroup,
    headGroup,
    capePivot,
    leftArmPivot,
    rightArmPivot,
    leftLegPivot,
    rightLegPivot,
    slashMesh,
    materials: [tunicMat, skinMat, pantsMat],
  };
}

function createEnemyMesh(enemy) {
  const group = new THREE.Group();
  const isBoss = enemy.type === 'boss';
  const scale = isBoss ? 2.2 : 1.0;

  let mainColor = 0x22c55e;
  let accentColor = 0xfef08a;
  if (enemy.type === 'scorpion') {
    mainColor = 0xd97706;
    accentColor = 0xef4444;
  } else if (enemy.type === 'ice_monster') {
    mainColor = 0x38bdf8;
    accentColor = 0xe0f2fe;
  } else if (enemy.type === 'fire_creature') {
    mainColor = 0xea580c;
    accentColor = 0xfacc15;
  } else if (enemy.type === 'guardian') {
    mainColor = 0x6366f1;
    accentColor = 0xf472b6;
  } else if (isBoss) {
    const bossColors = {
      1: [0x15803d, 0xa3e635],
      2: [0xb45309, 0xfbbf24],
      3: [0x0284c7, 0xbae6fd],
      4: [0xb91c1c, 0xfb923c],
      5: [0x4c1d95, 0xf5d0fe],
    };
    [mainColor, accentColor] = bossColors[enemy.bossId] || [0x9333ea, 0xfacc15];
  }

  const bodyMat = new THREE.MeshStandardMaterial({
    color: mainColor,
    roughness: 0.45,
    emissive: isBoss ? mainColor : 0x000000,
    emissiveIntensity: isBoss ? 0.22 : 0,
  });
  const eyeMat = new THREE.MeshBasicMaterial({ color: accentColor });

  if (enemy.type === 'slime') {
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.65, 16, 12), bodyMat);
    dome.scale.set(1.15, 0.85, 1.15);
    dome.position.y = 0.52;
    dome.castShadow = true;
    group.add(dome);
  } else if (enemy.type === 'scorpion') {
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.45, 1.2), bodyMat);
    body.position.y = 0.4;
    body.castShadow = true;
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.95, 0.25), bodyMat);
    tail.position.set(0, 0.85, -0.55);
    tail.rotation.x = 0.4;
    const stinger = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.4, 8), eyeMat);
    stinger.position.set(0, 1.3, -0.35);
    stinger.rotation.x = Math.PI * 0.7;
    group.add(body, tail, stinger);
  } else {
    // Golem / Guardian / Boss Titan
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.95 * scale, 1.15 * scale, 0.7 * scale), bodyMat);
    torso.position.y = 1.0 * scale;
    torso.castShadow = true;
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.55 * scale, 0.55 * scale, 0.55 * scale), bodyMat);
    head.position.y = 1.85 * scale;
    const crown = new THREE.Mesh(new THREE.ConeGeometry(0.38 * scale, 0.5 * scale, 5), eyeMat);
    crown.position.y = 2.35 * scale;
    const armL = new THREE.Mesh(new THREE.BoxGeometry(0.32 * scale, 1.0 * scale, 0.32 * scale), bodyMat);
    armL.position.set(-0.72 * scale, 1.0 * scale, 0);
    const armR = armL.clone();
    armR.position.x = 0.72 * scale;
    group.add(torso, head, crown, armL, armR);
  }

  // Glowing Eyes
  const eyeY = enemy.type === 'slime' ? 0.62 : enemy.type === 'scorpion' ? 0.5 : 1.85 * scale;
  const eyeZ = enemy.type === 'slime' ? 0.58 : enemy.type === 'scorpion' ? 0.61 : 0.29 * scale;
  const eye1 = new THREE.Mesh(new THREE.BoxGeometry(0.14 * scale, 0.12 * scale, 0.06), eyeMat);
  eye1.position.set(-0.18 * scale, eyeY, eyeZ);
  const eye2 = eye1.clone();
  eye2.position.x = 0.18 * scale;
  group.add(eye1, eye2);

  // Floating 3D Health Bar Sprite
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 24;
  const ctx = canvas.getContext('2d');
  const tex = new THREE.CanvasTexture(canvas);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
  sprite.position.y = isBoss ? 5.6 : 2.1;
  sprite.scale.set(isBoss ? 3.2 : 1.5, isBoss ? 0.55 : 0.28, 1);
  group.add(sprite);

  const updateHealthBar = (hp, maxHp) => {
    ctx.clearRect(0, 0, 128, 24);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.fillRect(2, 4, 124, 16);
    const pct = Math.max(0, Math.min(1, hp / maxHp));
    ctx.fillStyle = isBoss ? '#f59e0b' : pct > 0.4 ? '#22c55e' : '#ef4444';
    ctx.fillRect(5, 7, 118 * pct, 10);
    tex.needsUpdate = true;
  };
  updateHealthBar(enemy.hp, enemy.maxHp);

  return { group, bodyMat, updateHealthBar, isBoss };
}

// ============================================================================
// 5. MAIN APPLICATION COMPONENT
// ============================================================================
export default function App() {
  // Persistent Save State
  const [saveData, setSaveData] = useState(() => loadSaveData());

  // Screen & Modal States
  const [screen, setScreen] = useState('menu'); // 'menu' | 'playing' | 'paused' | 'level_complete' | 'gameover' | 'victory'
  const [activeModal, setActiveModal] = useState(null); // null | 'levels' | 'settings' | 'howto' | 'credits' | 'confirm_reset'
  const [currentLevelId, setCurrentLevelId] = useState(1);
  const [levelInstanceKey, setLevelInstanceKey] = useState(0);
  const [isLoadingScene, setIsLoadingScene] = useState(false);

  // Live HUD Telemetry State (Updated throttled from 3D Engine for 60fps smoothness)
  const [hud, setHud] = useState({
    hp: 100,
    maxHp: 100,
    coins: 0,
    crystals: 0,
    hasKey: false,
    runesLit: 0,
    runesRequired: 0,
    bossHp: 0,
    bossMaxHp: 0,
    bossName: '',
    bossActive: false,
    objective: 'Explore the realm and defeat the Guardian!',
    interactPrompt: null,
    fps: 60,
    elapsedTime: 0,
    playerPos: { x: 0, z: 0 },
    miniMapEntities: [],
  });

  const [levelSummary, setLevelSummary] = useState({
    coins: 0,
    enemiesDefeated: 0,
    treasuresFound: 0,
    timeSeconds: 0,
    stars: 3,
    artifactName: '',
  });

  // Mobile Touch Detection & Virtual Controls State
  const [isTouchDevice, setIsTouchDevice] = useState(false);
  const [joystickVisual, setJoystickVisual] = useState({ active: false, dx: 0, dy: 0 });
  const [runToggleMobile, setRunToggleMobile] = useState(false);

  // Shared Input Ref (Zero React re-render overhead inside 60fps loop)
  const inputRef = useRef({
    forward: 0,
    right: 0,
    jumpPressed: false,
    runHeld: false,
    attackPressed: false,
    interactPressed: false,
    camYawDelta: 0,
    camPitchDelta: 0,
  });

  // Engine Control Commands Ref (Restart Checkpoint, etc.)
  const engineCmdRef = useRef({
    respawnAtCheckpoint: null,
  });

  const mountRef = useRef(null);

  useEffect(() => {
    const checkTouch = () => {
      setIsTouchDevice('ontouchstart' in window || navigator.maxTouchPoints > 0 || window.innerWidth < 900);
    };
    checkTouch();
    window.addEventListener('resize', checkTouch);
    return () => window.removeEventListener('resize', checkTouch);
  }, []);

  useEffect(() => {
    soundEngine.applySettings(saveData.settings);
  }, [saveData.settings]);

  const updateSettings = useCallback((partial) => {
    setSaveData((prev) => {
      const next = { ...prev, settings: { ...prev.settings, ...partial } };
      persistSaveData(next);
      return next;
    });
  }, []);

  const startLevel = useCallback((lvlId) => {
    soundEngine.unlock();
    setIsLoadingScene(true);
    setCurrentLevelId(lvlId);
    setLevelInstanceKey((k) => k + 1);
    setActiveModal(null);
    setScreen('playing');
    soundEngine.startMusic(lvlId);
    setTimeout(() => setIsLoadingScene(false), 320);
  }, []);

  const handleNewGame = () => {
    soundEngine.unlock();
    const fresh = {
      ...DEFAULT_SAVE,
      settings: { ...saveData.settings },
    };
    setSaveData(fresh);
    persistSaveData(fresh);
    startLevel(1);
  };

  const handleContinueGame = () => {
    soundEngine.unlock();
    startLevel(saveData.lastLevel || 1);
  };

  const handleResetProgress = () => {
    const reset = {
      ...DEFAULT_SAVE,
      settings: { ...saveData.settings },
    };
    setSaveData(reset);
    persistSaveData(reset);
    setActiveModal(null);
  };

  // ==========================================================================
  // 6. KEYBOARD & MOUSE LISTENERS
  // ==========================================================================
  useEffect(() => {
    const keysDown = new Set();

    const syncMovement = () => {
      let fwd = 0;
      let rgt = 0;
      if (keysDown.has('KeyW') || keysDown.has('ArrowUp')) fwd += 1;
      if (keysDown.has('KeyS') || keysDown.has('ArrowDown')) fwd -= 1;
      if (keysDown.has('KeyD') || keysDown.has('ArrowRight')) rgt += 1;
      if (keysDown.has('KeyA') || keysDown.has('ArrowLeft')) rgt -= 1;
      inputRef.current.forward = fwd;
      inputRef.current.right = rgt;
      inputRef.current.runHeld = keysDown.has('ShiftLeft') || keysDown.has('ShiftRight') || runToggleMobile;
    };

    const onKeyDown = (e) => {
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        if (screen === 'playing') e.preventDefault();
      }
      soundEngine.unlock();

      if (e.code === 'Escape') {
        if (screen === 'playing') {
          setScreen('paused');
          setActiveModal(null);
        } else if (screen === 'paused') {
          setScreen('playing');
          setActiveModal(null);
        }
        return;
      }

      if (screen !== 'playing') return;

      keysDown.add(e.code);
      if (e.code === 'Space') inputRef.current.jumpPressed = true;
      if (e.code === 'KeyJ') inputRef.current.attackPressed = true;
      if (e.code === 'KeyE') inputRef.current.interactPressed = true;
      syncMovement();
    };

    const onKeyUp = (e) => {
      keysDown.delete(e.code);
      syncMovement();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [screen, runToggleMobile]);

  useEffect(() => {
    inputRef.current.runHeld = runToggleMobile;
  }, [runToggleMobile]);

  // ==========================================================================
  // 7. THREE.JS 3D WORLD, PHYSICS, AI & GAME LOOP
  // ==========================================================================
  useEffect(() => {
    if (screen !== 'playing' && screen !== 'paused') return;
    const container = mountRef.current;
    if (!container) return;

    const levelData = buildLevelData(currentLevelId);
    const meta = levelData.meta;
    const quality = saveData.settings.graphicsQuality;

    // Renderer Setup
    const renderer = new THREE.WebGLRenderer({
      antialias: quality !== 'low',
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, quality === 'high' ? 2 : quality === 'medium' ? 1.5 : 1));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.shadowMap.enabled = quality !== 'low';
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    // Scene & Atmospheric Fog
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(meta.skyBottom);
    scene.fog = new THREE.FogExp2(meta.fogColor, meta.fogDensity);

    // Gradient Sky Dome
    const skyGeo = new THREE.SphereGeometry(220, 24, 16);
    const skyCanvas = document.createElement('canvas');
    skyCanvas.width = 32;
    skyCanvas.height = 256;
    const sCtx = skyCanvas.getContext('2d');
    const grad = sCtx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, '#' + new THREE.Color(meta.skyTop).getHexString());
    grad.addColorStop(0.65, '#' + new THREE.Color(meta.skyBottom).getHexString());
    grad.addColorStop(1, '#' + new THREE.Color(meta.fogColor).getHexString());
    sCtx.fillStyle = grad;
    sCtx.fillRect(0, 0, 32, 256);
    const skyTex = new THREE.CanvasTexture(skyCanvas);
    const skyMesh = new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false }));
    scene.add(skyMesh);

    // Camera
    const camera = new THREE.PerspectiveCamera(60, container.clientWidth / container.clientHeight, 0.1, 350);

    // Lighting
    const hemiLight = new THREE.HemisphereLight(meta.ambientColor, 0x334155, 0.85);
    scene.add(hemiLight);

    const dirLight = new THREE.DirectionalLight(meta.sunColor, 1.15);
    dirLight.position.set(25, 45, 20);
    if (quality !== 'low') {
      dirLight.castShadow = true;
      const mapSize = quality === 'high' ? 2048 : 1024;
      dirLight.shadow.mapSize.width = mapSize;
      dirLight.shadow.mapSize.height = mapSize;
      dirLight.shadow.camera.near = 5;
      dirLight.shadow.camera.far = 160;
      const d = 48;
      dirLight.shadow.camera.left = -d;
      dirLight.shadow.camera.right = d;
      dirLight.shadow.camera.top = d;
      dirLight.shadow.camera.bottom = -d;
    }
    scene.add(dirLight);
    scene.add(dirLight.target);

    // Animated Water / Lava / Quicksand Sea Plane
    const seaGeo = new THREE.PlaneGeometry(360, 360, 32, 32);
    const seaMat = new THREE.MeshStandardMaterial({
      color: meta.waterColor,
      roughness: meta.hazardType === 'lava' ? 0.3 : 0.15,
      metalness: meta.hazardType === 'water' ? 0.5 : 0.1,
      emissive: meta.hazardType === 'lava' ? 0xdc2626 : 0x000000,
      emissiveIntensity: meta.hazardType === 'lava' ? 0.65 : 0,
      transparent: true,
      opacity: meta.hazardType === 'lava' ? 0.96 : 0.84,
    });
    const seaMesh = new THREE.Mesh(seaGeo, seaMat);
    seaMesh.rotation.x = -Math.PI / 2;
    seaMesh.position.set(0, meta.waterY, -50);
    scene.add(seaMesh);

    // Build Static Platforms + Environmental Props (Trees, Pyramids, Ice Spires, Obsidian Rocks, Floating Crystals)
    const colliders = [];
    const foliageMatrices = [];

    levelData.platforms.forEach((p, idx) => {
      const mat = new THREE.MeshStandardMaterial({
        color: p.color,
        roughness: p.style === 'ice' ? 0.18 : p.style === 'celestial' ? 0.35 : 0.78,
        metalness: p.style === 'celestial' ? 0.25 : 0.05,
        emissive: p.style === 'celestial' ? 0x312e81 : 0x000000,
        emissiveIntensity: p.style === 'celestial' ? 0.25 : 0,
      });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(p.w, p.h, p.d), mat);
      mesh.position.set(p.x, p.y, p.z);
      mesh.receiveShadow = true;
      mesh.castShadow = quality !== 'low';
      scene.add(mesh);

      colliders.push({
        minX: p.x - p.w / 2,
        maxX: p.x + p.w / 2,
        minY: p.y - p.h / 2,
        maxY: p.y + p.h / 2,
        minZ: p.z - p.d / 2,
        maxZ: p.z + p.d / 2,
        vx: 0,
        vy: 0,
        vz: 0,
      });

      // Decorative Biome Props on larger islands
      if (p.w >= 12 && p.d >= 12 && idx % 1 === 0) {
        const corners = [
          [p.x - p.w * 0.38, p.y + p.h / 2, p.z - p.d * 0.38],
          [p.x + p.w * 0.38, p.y + p.h / 2, p.z + p.d * 0.38],
        ];
        corners.forEach(([px, py, pz]) => {
          if (currentLevelId === 1) {
            // Stylized Low-Poly Tree
            const trunk = new THREE.Mesh(
              new THREE.CylinderGeometry(0.25, 0.38, 2.2, 7),
              new THREE.MeshStandardMaterial({ color: 0x78350f })
            );
            trunk.position.set(px, py + 1.1, pz);
            trunk.castShadow = quality !== 'low';
            const leaves = new THREE.Mesh(
              new THREE.ConeGeometry(1.5, 3.2, 7),
              new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.7 })
            );
            leaves.position.set(px, py + 3.2, pz);
            leaves.castShadow = quality !== 'low';
            scene.add(trunk, leaves);
          } else if (currentLevelId === 2) {
            // Desert Obelisk / Mini Pyramid
            const pyr = new THREE.Mesh(
              new THREE.ConeGeometry(1.7, 3.0, 4),
              new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.7 })
            );
            pyr.position.set(px, py + 1.5, pz);
            pyr.rotation.y = Math.PI / 4;
            scene.add(pyr);
          } else if (currentLevelId === 3) {
            // Glacial Crystal Spire
            const spire = new THREE.Mesh(
              new THREE.ConeGeometry(0.9, 3.5, 6),
              new THREE.MeshStandardMaterial({ color: 0x7dd3fc, roughness: 0.15, transparent: true, opacity: 0.85 })
            );
            spire.position.set(px, py + 1.75, pz);
            scene.add(spire);
          } else if (currentLevelId === 4) {
            // Volcanic Obsidian Spire
            const rock = new THREE.Mesh(
              new THREE.DodecahedronGeometry(1.2, 0),
              new THREE.MeshStandardMaterial({ color: 0x292524, emissive: 0x9a3412, emissiveIntensity: 0.25 })
            );
            rock.position.set(px, py + 1.0, pz);
            scene.add(rock);
          } else {
            // Celestial Ruin Pillar
            const col = new THREE.Mesh(
              new THREE.CylinderGeometry(0.45, 0.55, 4.2, 8),
              new THREE.MeshStandardMaterial({ color: 0xc7d2fe, emissive: 0x4f46e5, emissiveIntensity: 0.2 })
            );
            col.position.set(px, py + 2.1, pz);
            scene.add(col);
          }
        });
      }
    });

    // Instanced Ambient Floating Motes / Grass Blades for Optimization
    const moteCount = quality === 'low' ? 45 : quality === 'medium' ? 110 : 180;
    const moteGeo = new THREE.OctahedronGeometry(0.14, 0);
    const moteMat = new THREE.MeshBasicMaterial({ color: meta.artifactColor, transparent: true, opacity: 0.7 });
    const instancedMotes = new THREE.InstancedMesh(moteGeo, moteMat, moteCount);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < moteCount; i++) {
      const mx = (Math.random() - 0.5) * 44;
      const my = 1 + Math.random() * 11;
      const mz = 8 - Math.random() * 112;
      foliageMatrices.push({ x: mx, y: my, z: mz, phase: Math.random() * Math.PI * 2 });
      dummy.position.set(mx, my, mz);
      dummy.updateMatrix();
      instancedMotes.setMatrixAt(i, dummy.matrix);
    }
    scene.add(instancedMotes);

    // Moving Platforms
    const movingPlatObjs = levelData.movingPlatforms.map((mp) => {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(mp.w, mp.h, mp.d),
        new THREE.MeshStandardMaterial({ color: mp.color, roughness: 0.5, metalness: 0.2 })
      );
      mesh.position.set(mp.x, mp.y, mp.z);
      mesh.castShadow = quality !== 'low';
      mesh.receiveShadow = true;
      scene.add(mesh);

      const col = {
        minX: mp.x - mp.w / 2,
        maxX: mp.x + mp.w / 2,
        minY: mp.y - mp.h / 2,
        maxY: mp.y + mp.h / 2,
        minZ: mp.z - mp.d / 2,
        maxZ: mp.z + mp.d / 2,
        vx: 0,
        vy: 0,
        vz: 0,
      };
      colliders.push(col);
      return { ...mp, mesh, col, prevX: mp.x, prevY: mp.y, prevZ: mp.z };
    });

    // Hazards (Spikes, Quicksand, Falling Rocks)
    const hazardObjs = levelData.hazards.map((h) => {
      let mesh;
      if (h.type === 'spikes') {
        mesh = new THREE.Group();
        const spikeMat = new THREE.MeshStandardMaterial({ color: 0xe11d48, metalness: 0.6, roughness: 0.3 });
        for (let sx = -0.6; sx <= 0.61; sx += 0.6) {
          for (let sz = -0.6; sz <= 0.61; sz += 0.6) {
            const cone = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.75, 6), spikeMat);
            cone.position.set(sx, 0.25, sz);
            mesh.add(cone);
          }
        }
        mesh.position.set(h.x, h.y, h.z);
      } else if (h.type === 'quicksand') {
        mesh = new THREE.Mesh(
          new THREE.BoxGeometry(h.w, h.h, h.d),
          new THREE.MeshStandardMaterial({ color: 0x92400e, roughness: 0.95 })
        );
        mesh.position.set(h.x, h.y, h.z);
      } else {
        // Falling Icicle or Magma Boulder
        mesh = new THREE.Mesh(
          new THREE.DodecahedronGeometry(0.95, 0),
          new THREE.MeshStandardMaterial({
            color: currentLevelId === 3 ? 0xbae6fd : 0xea580c,
            emissive: currentLevelId === 4 ? 0xdc2626 : 0x0284c7,
            emissiveIntensity: 0.45,
          })
        );
        mesh.position.set(h.x, h.y, h.z);
      }
      scene.add(mesh);
      return { ...h, mesh, curY: h.y };
    });

    // Checkpoint Flag / Crystal Beacon
    const cpGroup = new THREE.Group();
    cpGroup.position.set(levelData.checkpoint.x, levelData.checkpoint.y, levelData.checkpoint.z);
    const cpBase = new THREE.Mesh(
      new THREE.CylinderGeometry(0.8, 1.0, 0.3, 12),
      new THREE.MeshStandardMaterial({ color: 0x475569 })
    );
    const cpGemMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, emissive: 0x334155, emissiveIntensity: 0.4 });
    const cpGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), cpGemMat);
    cpGem.position.y = 1.4;
    cpGroup.add(cpBase, cpGem);
    scene.add(cpGroup);

    // Goal Portal
    const portalGroup = new THREE.Group();
    portalGroup.position.set(levelData.portal.x, levelData.portal.y, levelData.portal.z);
    const portalRing = new THREE.Mesh(
      new THREE.TorusGeometry(2.1, 0.25, 12, 28),
      new THREE.MeshStandardMaterial({ color: 0xfbbf24, metalness: 0.7, roughness: 0.2 })
    );
    portalRing.position.y = 2.1;
    const portalCoreMat = new THREE.MeshBasicMaterial({
      color: meta.artifactColor,
      transparent: true,
      opacity: 0.3,
      side: THREE.DoubleSide,
    });
    const portalCore = new THREE.Mesh(new THREE.CircleGeometry(1.9, 24), portalCoreMat);
    portalCore.position.y = 2.1;
    portalGroup.add(portalRing, portalCore);
    scene.add(portalGroup);

    // Interactables (Gates, Rune Pillars, Hidden Treasure Chests)
    const interactableObjs = levelData.interactables.map((item) => {
      if (item.type === 'gate') {
        const mesh = new THREE.Mesh(
          new THREE.BoxGeometry(item.w, item.h, item.d),
          new THREE.MeshStandardMaterial({
            color: 0xf59e0b,
            metalness: 0.65,
            roughness: 0.25,
            emissive: 0xb45309,
            emissiveIntensity: 0.35,
          })
        );
        mesh.position.set(item.x, item.y, item.z);
        scene.add(mesh);
        const col = {
          minX: item.x - item.w / 2,
          maxX: item.x + item.w / 2,
          minY: item.y - item.h / 2,
          maxY: item.y + item.h / 2,
          minZ: item.z - item.d / 2,
          maxZ: item.z + item.d / 2,
          vx: 0,
          vy: 0,
          vz: 0,
          disabled: false,
        };
        colliders.push(col);
        return { ...item, mesh, col };
      } else if (item.type === 'rune') {
        const group = new THREE.Group();
        group.position.set(item.x, item.y, item.z);
        const pillar = new THREE.Mesh(
          new THREE.BoxGeometry(1.1, 2.4, 1.1),
          new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.6 })
        );
        const orbMat = new THREE.MeshStandardMaterial({
          color: 0x64748b,
          emissive: 0x1e293b,
          emissiveIntensity: 0.4,
        });
        const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.45, 0), orbMat);
        orb.position.y = 1.65;
        group.add(pillar, orb);
        scene.add(group);
        return { ...item, mesh: group, orbMat, orb };
      } else {
        // Hidden Treasure Chest
        const group = new THREE.Group();
        group.position.set(item.x, item.y, item.z);
        const base = new THREE.Mesh(
          new THREE.BoxGeometry(1.3, 0.75, 0.9),
          new THREE.MeshStandardMaterial({ color: 0x92400e, roughness: 0.5 })
        );
        base.position.y = 0.38;
        const lid = new THREE.Mesh(
          new THREE.BoxGeometry(1.36, 0.32, 0.96),
          new THREE.MeshStandardMaterial({ color: 0xfbbf24, metalness: 0.7, roughness: 0.25 })
        );
        lid.position.y = 0.88;
        group.add(base, lid);
        scene.add(group);
        return { ...item, mesh: group, lid };
      }
    });

    // Collectibles (Gold Coins, Silver Coins, Crystals, Potions, Ancient Key, Artifact)
    const collectibleObjs = [];
    const spawnCollectible = (c) => {
      let mesh;
      if (c.type === 'gold' || c.type === 'silver') {
        mesh = new THREE.Mesh(
          new THREE.CylinderGeometry(0.42, 0.42, 0.14, 16),
          new THREE.MeshStandardMaterial({
            color: c.type === 'gold' ? 0xfacc15 : 0xe2e8f0,
            metalness: 0.85,
            roughness: 0.2,
            emissive: c.type === 'gold' ? 0xca8a04 : 0x64748b,
            emissiveIntensity: 0.25,
          })
        );
        mesh.rotation.z = Math.PI / 2;
      } else if (c.type === 'crystal') {
        mesh = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.48, 0),
          new THREE.MeshStandardMaterial({
            color: 0x38bdf8,
            emissive: 0x0284c7,
            emissiveIntensity: 0.55,
            roughness: 0.15,
          })
        );
      } else if (c.type === 'potion') {
        mesh = new THREE.Mesh(
          new THREE.SphereGeometry(0.45, 12, 12),
          new THREE.MeshStandardMaterial({
            color: 0xf43f5e,
            emissive: 0xe11d48,
            emissiveIntensity: 0.55,
          })
        );
      } else if (c.type === 'key') {
        mesh = new THREE.Group();
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(0.32, 0.09, 8, 16),
          new THREE.MeshStandardMaterial({ color: 0xfbbf24, emissive: 0xd97706, emissiveIntensity: 0.6, metalness: 0.8 })
        );
        ring.position.y = 0.35;
        const shaft = new THREE.Mesh(
          new THREE.BoxGeometry(0.14, 0.7, 0.1),
          new THREE.MeshStandardMaterial({ color: 0xfbbf24, metalness: 0.8 })
        );
        shaft.position.y = -0.15;
        mesh.add(ring, shaft);
      } else if (c.type === 'artifact') {
        mesh = new THREE.Group();
        const core = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.85, 1),
          new THREE.MeshStandardMaterial({
            color: meta.artifactColor,
            emissive: meta.artifactColor,
            emissiveIntensity: 0.8,
            metalness: 0.5,
            roughness: 0.1,
          })
        );
        const halo = new THREE.Mesh(
          new THREE.TorusGeometry(1.2, 0.08, 8, 24),
          new THREE.MeshBasicMaterial({ color: 0xfef08a })
        );
        mesh.add(core, halo);
      }
      mesh.position.set(c.x, c.y, c.z);
      scene.add(mesh);
      collectibleObjs.push({ ...c, mesh, collected: false, baseY: c.y });
    };

    levelData.collectibles.forEach(spawnCollectible);

    // Enemies & Bosses
    const enemyObjs = levelData.enemies.map((e) => {
      const built = createEnemyMesh(e);
      built.group.position.set(e.x, e.y, e.z);
      scene.add(built.group);
      return {
        ...e,
        ...built,
        startX: e.x,
        startZ: e.z,
        vx: 0,
        vy: 0,
        vz: 0,
        alive: true,
        hurtTimer: 0,
        attackCooldown: 0,
        specialTimer: 3.0,
      };
    });

    // Particle Burst System
    const particles = [];
    const spawnBurst = (x, y, z, color, count = 14) => {
      const geo = new THREE.BoxGeometry(0.18, 0.18, 0.18);
      const mat = new THREE.MeshBasicMaterial({ color });
      for (let i = 0; i < count; i++) {
        const m = new THREE.Mesh(geo, mat);
        m.position.set(x, y, z);
        scene.add(m);
        particles.push({
          mesh: m,
          vx: (Math.random() - 0.5) * 7,
          vy: 2 + Math.random() * 5,
          vz: (Math.random() - 0.5) * 7,
          life: 0.65,
        });
      }
    };

    // Player Character (ARKA)
    const arka = createArkaCharacter();
    scene.add(arka.root);

    const player = {
      x: levelData.spawn.x,
      y: levelData.spawn.y,
      z: levelData.spawn.z,
      vx: 0,
      vy: 0,
      vz: 0,
      radius: 0.42,
      height: 1.8,
      yaw: Math.PI, // Facing -Z into level
      grounded: false,
      wasGrounded: false,
      hp: 100,
      maxHp: 100,
      invulnTimer: 0,
      attackTimer: 0,
      attackCooldown: 0,
      attackHasHitSet: new Set(),
      landSquash: 0,
      stepTimer: 0,
      animTime: 0,
      activeCheckpoint: { ...levelData.spawn },
      checkpointActivated: false,
      coins: 0,
      crystals: 0,
      enemiesDefeated: 0,
      treasuresFound: 0,
      hasKey: false,
      artifactCollected: false,
      dead: false,
      victory: false,
    };

    engineCmdRef.current.respawnAtCheckpoint = () => {
      player.x = player.activeCheckpoint.x;
      player.y = player.activeCheckpoint.y + 0.5;
      player.z = player.activeCheckpoint.z;
      player.vx = 0;
      player.vy = 0;
      player.vz = 0;
      player.hp = player.maxHp;
      player.dead = false;
      player.invulnTimer = 1.2;
      setScreen('playing');
    };

    // Camera Orbit State & Desktop Mouse / Wheel Controls
    const camState = {
      yaw: 0,
      pitch: 0.38,
      distance: 9.5,
      curPos: new THREE.Vector3(player.x, player.y + 4, player.z + 9),
      isDragging: false,
      lastMouseX: 0,
      lastMouseY: 0,
    };

    const onMouseDown = (e) => {
      if (e.button === 0 && screen === 'playing') {
        camState.isDragging = true;
        camState.lastMouseX = e.clientX;
        camState.lastMouseY = e.clientY;
      }
    };
    const onMouseMove = (e) => {
      if (!camState.isDragging) return;
      const dx = e.clientX - camState.lastMouseX;
      const dy = e.clientY - camState.lastMouseY;
      camState.lastMouseX = e.clientX;
      camState.lastMouseY = e.clientY;
      const sens = 0.0055 * saveData.settings.cameraSensitivity;
      camState.yaw -= dx * sens;
      camState.pitch = Math.max(0.12, Math.min(1.22, camState.pitch + dy * sens));
    };
    const onMouseUp = () => {
      camState.isDragging = false;
    };
    const onWheel = (e) => {
      camState.distance = Math.max(4.5, Math.min(16.5, camState.distance + e.deltaY * 0.005));
    };

    const domEl = renderer.domElement;
    domEl.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    domEl.addEventListener('wheel', onWheel, { passive: true });

    const onResize = () => {
      if (!container) return;
      camera.aspect = container.clientWidth / container.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(container.clientWidth, container.clientHeight);
    };
    window.addEventListener('resize', onResize);

    // Helper: Damage Player
    const damagePlayer = (amount, knockX = 0, knockZ = 0) => {
      if (player.invulnTimer > 0 || player.dead || player.victory) return;
      player.hp = Math.max(0, player.hp - amount);
      player.invulnTimer = 1.05;
      player.vy = 6.2;
      player.vx = knockX;
      player.vz = knockZ;
      soundEngine.playPlayerHurt();
      spawnBurst(player.x, player.y + 1.0, player.z, 0xef4444, 14);

      if (player.hp <= 0) {
        player.dead = true;
        soundEngine.playGameOver();
        setSaveData((prev) => {
          const next = { ...prev, deaths: prev.deaths + 1 };
          persistSaveData(next);
          return next;
        });
        setTimeout(() => setScreen('gameover'), 650);
      }
    };

    // Main Simulation Loop
    let animFrameId;
    let lastTime = performance.now();
    let elapsedTotal = 0;
    let hudSyncTimer = 0;
    let fpsCounter = 0;
    let fpsTimer = 0;
    let currentFps = 60;

    const animate = (now) => {
      animFrameId = requestAnimationFrame(animate);
      const rawDt = (now - lastTime) / 1000;
      lastTime = now;
      const dt = Math.min(rawDt, 0.05);

      fpsCounter++;
      fpsTimer += rawDt;
      if (fpsTimer >= 0.5) {
        currentFps = Math.round(fpsCounter / fpsTimer);
        fpsCounter = 0;
        fpsTimer = 0;
      }

      if (screen === 'paused') {
        renderer.render(scene, camera);
        return;
      }

      elapsedTotal += dt;

      // 1. Animate Water / Lava / Ambient Motes
      seaMesh.position.y = meta.waterY + Math.sin(elapsedTotal * 2.0) * 0.14;
      for (let i = 0; i < moteCount; i++) {
        const m = foliageMatrices[i];
        dummy.position.set(
          m.x + Math.sin(elapsedTotal + m.phase) * 0.4,
          m.y + Math.cos(elapsedTotal * 1.4 + m.phase) * 0.35,
          m.z
        );
        dummy.rotation.set(elapsedTotal * 0.8, elapsedTotal * 1.1, 0);
        dummy.updateMatrix();
        instancedMotes.setMatrixAt(i, dummy.matrix);
      }
      instancedMotes.instanceMatrix.needsUpdate = true;

      // 2. Update Moving Platforms & Their Colliders
      movingPlatObjs.forEach((mp) => {
        mp.prevX = mp.mesh.position.x;
        mp.prevY = mp.mesh.position.y;
        mp.prevZ = mp.mesh.position.z;
        const offset = Math.sin(elapsedTotal * mp.speed + mp.phase) * mp.range;
        if (mp.axis === 'x') mp.mesh.position.x = mp.x + offset;
        if (mp.axis === 'y') mp.mesh.position.y = mp.y + offset;
        if (mp.axis === 'z') mp.mesh.position.z = mp.z + offset;

        mp.col.vx = (mp.mesh.position.x - mp.prevX) / Math.max(dt, 0.001);
        mp.col.vy = (mp.mesh.position.y - mp.prevY) / Math.max(dt, 0.001);
        mp.col.vz = (mp.mesh.position.z - mp.prevZ) / Math.max(dt, 0.001);
        mp.col.minX = mp.mesh.position.x - mp.w / 2;
        mp.col.maxX = mp.mesh.position.x + mp.w / 2;
        mp.col.minY = mp.mesh.position.y - mp.h / 2;
        mp.col.maxY = mp.mesh.position.y + mp.h / 2;
        mp.col.minZ = mp.mesh.position.z - mp.d / 2;
        mp.col.maxZ = mp.mesh.position.z + mp.d / 2;
      });

      // 3. Camera Touch Input Integration
      if (inputRef.current.camYawDelta !== 0 || inputRef.current.camPitchDelta !== 0) {
        const sens = saveData.settings.cameraSensitivity;
        camState.yaw -= inputRef.current.camYawDelta * sens;
        camState.pitch = Math.max(0.12, Math.min(1.22, camState.pitch + inputRef.current.camPitchDelta * sens));
        inputRef.current.camYawDelta = 0;
        inputRef.current.camPitchDelta = 0;
      }

      // 4. Player Movement, Jumping & Swept AABB Collision
      if (!player.dead && !player.victory) {
        if (player.invulnTimer > 0) player.invulnTimer = Math.max(0, player.invulnTimer - dt);
        if (player.attackCooldown > 0) player.attackCooldown = Math.max(0, player.attackCooldown - dt);
        if (player.attackTimer > 0) player.attackTimer = Math.max(0, player.attackTimer - dt);

        // Camera-relative movement direction
        const inp = inputRef.current;
        const moveMag = Math.min(1, Math.hypot(inp.forward, inp.right));
        const isRunning = inp.runHeld && moveMag > 0.1;
        const targetSpeed = isRunning ? 10.6 : 6.6;

        if (moveMag > 0.05) {
          const camForwardX = -Math.sin(camState.yaw);
          const camForwardZ = -Math.cos(camState.yaw);
          const camRightX = Math.cos(camState.yaw);
          const camRightZ = -Math.sin(camState.yaw);

          const wishX = (camForwardX * inp.forward + camRightX * inp.right) / moveMag;
          const wishZ = (camForwardZ * inp.forward + camRightZ * inp.right) / moveMag;

          const accel = player.grounded ? (meta.friction > 0.9 ? 18 : 42) : 20;
          player.vx += (wishX * targetSpeed * moveMag - player.vx) * Math.min(1, accel * dt);
          player.vz += (wishZ * targetSpeed * moveMag - player.vz) * Math.min(1, accel * dt);

          // Smooth character rotation towards movement direction
          const desiredYaw = Math.atan2(wishX, wishZ);
          let diff = desiredYaw - player.yaw;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          player.yaw += diff * Math.min(1, 14 * dt);
        } else {
          // Friction damping (slippery on Level 3 ice!)
          const damp = player.grounded ? Math.pow(1 - meta.friction, dt * 12) : 0.96;
          player.vx *= damp;
          player.vz *= damp;
        }

        // Jump
        if (inp.jumpPressed) {
          inp.jumpPressed = false;
          if (player.grounded) {
            player.vy = 11.4;
            player.grounded = false;
            soundEngine.playJump();
          }
        }

        // Attack
        if (inp.attackPressed) {
          inp.attackPressed = false;
          if (player.attackCooldown <= 0) {
            player.attackTimer = 0.28;
            player.attackCooldown = 0.42;
            player.attackHasHitSet.clear();
            soundEngine.playAttack();
          }
        }

        // Gravity
        player.vy -= 26.5 * dt;
        player.vy = Math.max(-28, player.vy);

        // Integrate X and resolve X collisions
        player.x += player.vx * dt;
        for (let i = 0; i < colliders.length; i++) {
          const c = colliders[i];
          if (c.disabled) continue;
          if (
            player.y + player.height > c.minY + 0.08 &&
            player.y < c.maxY - 0.08 &&
            player.z + player.radius > c.minZ &&
            player.z - player.radius < c.maxZ
          ) {
            if (player.x + player.radius > c.minX && player.x - player.radius < c.maxX) {
              if (player.vx > 0) player.x = c.minX - player.radius;
              else if (player.vx < 0) player.x = c.maxX + player.radius;
              player.vx = 0;
            }
          }
        }

        // Integrate Z and resolve Z collisions
        player.z += player.vz * dt;
        for (let i = 0; i < colliders.length; i++) {
          const c = colliders[i];
          if (c.disabled) continue;
          if (
            player.y + player.height > c.minY + 0.08 &&
            player.y < c.maxY - 0.08 &&
            player.x + player.radius > c.minX &&
            player.x - player.radius < c.maxX
          ) {
            if (player.z + player.radius > c.minZ && player.z - player.radius < c.maxZ) {
              if (player.vz > 0) player.z = c.minZ - player.radius;
              else if (player.vz < 0) player.z = c.maxZ + player.radius;
              player.vz = 0;
            }
          }
        }

        // Integrate Y and resolve Ground / Ceiling collisions
        player.wasGrounded = player.grounded;
        player.grounded = false;
        let standingPlatform = null;

        player.y += player.vy * dt;
        for (let i = 0; i < colliders.length; i++) {
          const c = colliders[i];
          if (c.disabled) continue;
          if (
            player.x + player.radius > c.minX &&
            player.x - player.radius < c.maxX &&
            player.z + player.radius > c.minZ &&
            player.z - player.radius < c.maxZ
          ) {
            if (player.y <= c.maxY && player.y + player.height > c.minY) {
              if (player.vy <= 0 && player.y >= c.maxY - 0.65) {
                player.y = c.maxY;
                player.vy = 0;
                player.grounded = true;
                standingPlatform = c;
              } else if (player.vy > 0 && player.y + player.height <= c.minY + 0.65) {
                player.y = c.minY - player.height;
                player.vy = 0;
              }
            }
          }
        }

        // Inherit moving platform velocity
        if (standingPlatform && (standingPlatform.vx !== 0 || standingPlatform.vz !== 0)) {
          player.x += standingPlatform.vx * dt;
          player.z += standingPlatform.vz * dt;
        }

        // Landing feedback
        if (player.grounded && !player.wasGrounded) {
          player.landSquash = 0.28;
          soundEngine.playLand();
        }

        // Sea / Lava / Abyss Fall Check
        if (player.y < meta.waterY + 0.2) {
          if (meta.hazardType === 'lava') {
            damagePlayer(45, 0, 0);
          } else {
            damagePlayer(20, 0, 0);
          }
          if (!player.dead) {
            player.x = player.activeCheckpoint.x;
            player.y = player.activeCheckpoint.y + 1.0;
            player.z = player.activeCheckpoint.z;
            player.vx = 0;
            player.vy = 0;
            player.vz = 0;
          }
        }
      }

      // 5. Articulated Character Procedural Animation (ARKA)
      arka.root.position.set(player.x, player.y, player.z);
      arka.root.rotation.y = player.yaw;

      // Invulnerability blink
      arka.root.visible = player.invulnTimer <= 0 || Math.floor(player.invulnTimer * 18) % 2 === 0;

      const horizSpeed = Math.hypot(player.vx, player.vz);
      if (player.dead) {
        arka.root.rotation.x = THREE.MathUtils.lerp(arka.root.rotation.x, -Math.PI / 2, dt * 8);
      } else if (player.victory) {
        arka.root.rotation.y += dt * 4;
        arka.rightArmPivot.rotation.x = -Math.PI * 0.85;
        arka.leftArmPivot.rotation.x = -Math.PI * 0.85;
      } else {
        arka.root.rotation.x = 0;
        if (player.landSquash > 0) {
          player.landSquash = Math.max(0, player.landSquash - dt * 1.4);
          const sq = 1 - player.landSquash * 0.55;
          arka.root.scale.set(1 + player.landSquash * 0.3, sq, 1 + player.landSquash * 0.3);
        } else {
          arka.root.scale.set(1, 1, 1);
        }

        if (!player.grounded) {
          // Jumping / Falling pose
          arka.leftLegPivot.rotation.x = 0.45;
          arka.rightLegPivot.rotation.x = -0.35;
          arka.leftArmPivot.rotation.x = -0.7;
          arka.capePivot.rotation.x = 0.65;
        } else if (horizSpeed > 0.6) {
          // Walk / Run cycle
          const freq = horizSpeed > 7.5 ? 14 : 9.5;
          player.animTime += dt * freq;
          const swing = Math.sin(player.animTime) * (horizSpeed > 7.5 ? 0.85 : 0.55);
          arka.leftLegPivot.rotation.x = swing;
          arka.rightLegPivot.rotation.x = -swing;
          arka.leftArmPivot.rotation.x = -swing * 0.85;
          arka.bodyGroup.position.y = 0.95 + Math.abs(Math.cos(player.animTime)) * 0.08;
          arka.capePivot.rotation.x = 0.35 + (horizSpeed / 11) * 0.55 + Math.sin(player.animTime * 2) * 0.1;

          // Footstep Audio
          player.stepTimer += dt * (horizSpeed > 7.5 ? 3.2 : 2.1);
          if (player.stepTimer >= 1) {
            player.stepTimer = 0;
            soundEngine.playStep(horizSpeed > 7.5);
          }
        } else {
          // Idle breathing
          player.animTime += dt * 2.5;
          arka.leftLegPivot.rotation.x = THREE.MathUtils.lerp(arka.leftLegPivot.rotation.x, 0, dt * 10);
          arka.rightLegPivot.rotation.x = THREE.MathUtils.lerp(arka.rightLegPivot.rotation.x, 0, dt * 10);
          arka.leftArmPivot.rotation.x = Math.sin(player.animTime) * 0.08;
          arka.bodyGroup.position.y = 0.95 + Math.sin(player.animTime) * 0.03;
          arka.capePivot.rotation.x = 0.16 + Math.sin(player.animTime) * 0.06;
        }

        // Sword Slash Attack Animation & Arc Trail
        if (player.attackTimer > 0) {
          const t = 1 - player.attackTimer / 0.28;
          arka.rightArmPivot.rotation.x = -Math.PI * 0.75 + t * Math.PI * 1.1;
          arka.rightArmPivot.rotation.z = -0.35;
          arka.slashMesh.material.opacity = Math.sin(t * Math.PI) * 0.85;
          arka.slashMesh.rotation.z = -0.8 + t * 1.6;
        } else {
          arka.rightArmPivot.rotation.x = THREE.MathUtils.lerp(
            arka.rightArmPivot.rotation.x,
            horizSpeed > 0.6 ? Math.sin(player.animTime) * 0.6 : -0.15,
            dt * 12
          );
          arka.rightArmPivot.rotation.z = 0;
          arka.slashMesh.material.opacity = 0;
        }
      }

      // 6. Hazards Update & Collision
      hazardObjs.forEach((h) => {
        if (h.type === 'falling_rock') {
          const cyclePos = ((elapsedTotal + h.offset) % h.cycle) / h.cycle;
          if (cyclePos < 0.65) {
            h.curY = h.y - Math.pow(cyclePos / 0.65, 2) * 9.5;
          } else {
            h.curY = h.y;
          }
          h.mesh.position.y = h.curY;
          h.mesh.rotation.y += dt * 2;
        }

        const dx = Math.abs(player.x - h.x);
        const dz = Math.abs(player.z - h.z);
        const dy = Math.abs(player.y + 0.8 - h.curY);
        if (dx < h.w * 0.5 + 0.3 && dz < h.d * 0.5 + 0.3 && dy < 1.1) {
          if (h.type === 'quicksand') {
            player.vx *= 0.65;
            player.vz *= 0.65;
            damagePlayer(10, 0, 0);
          } else {
            damagePlayer(18, (player.x - h.x) * 4, (player.z - h.z) * 4);
          }
        }
      });

      // 7. Checkpoint Activation
      cpGem.rotation.y += dt * 2.2;
      if (!player.checkpointActivated) {
        const cpDist = Math.hypot(player.x - levelData.checkpoint.x, player.z - levelData.checkpoint.z);
        if (cpDist < 2.6 && Math.abs(player.y - levelData.checkpoint.y) < 3.0) {
          player.checkpointActivated = true;
          player.activeCheckpoint = { ...levelData.checkpoint };
          cpGemMat.color.setHex(0x10b981);
          cpGemMat.emissive.setHex(0x059669);
          cpGemMat.emissiveIntensity = 0.9;
          soundEngine.playCheckpoint();
          spawnBurst(levelData.checkpoint.x, levelData.checkpoint.y + 1.5, levelData.checkpoint.z, 0x10b981, 20);
        }
      }

      // 8. Interactables (Runes, Gates, Treasure Chests)
      let nearestPrompt = null;
      const runesLitCount = interactableObjs.filter((i) => i.type === 'rune' && i.activated).length;
      const runesTotalCount = interactableObjs.filter((i) => i.type === 'rune').length;

      interactableObjs.forEach((item) => {
        if (item.type === 'rune') {
          item.orb.rotation.y += dt * 2;
          const dist = Math.hypot(player.x - item.x, player.z - item.z);
          if (!item.activated && dist < 2.8) {
            nearestPrompt = `[E] Activate ${item.label}`;
            if (inputRef.current.interactPressed) {
              inputRef.current.interactPressed = false;
              item.activated = true;
              item.orbMat.color.setHex(0xfbbf24);
              item.orbMat.emissive.setHex(0xf59e0b);
              item.orbMat.emissiveIntensity = 1.0;
              soundEngine.playCheckpoint();
              spawnBurst(item.x, item.y + 1.6, item.z, 0xfbbf24, 18);
            }
          }
        } else if (item.type === 'chest') {
          const dist = Math.hypot(player.x - item.x, player.z - item.z);
          if (!item.opened && dist < 2.6) {
            nearestPrompt = '[E] Open Ancient Treasure Chest';
            if (inputRef.current.interactPressed) {
              inputRef.current.interactPressed = false;
              item.opened = true;
              item.lid.rotation.x = -0.65;
              item.lid.position.z -= 0.25;
              player.treasuresFound += 1;
              player.coins += 10;
              player.crystals += 2;
              soundEngine.playUnlock();
              spawnBurst(item.x, item.y + 1.0, item.z, 0xfacc15, 24);
            }
          }
        } else if (item.type === 'gate' && item.locked) {
          const dist = Math.hypot(player.x - item.x, player.z - item.z);
          const canUnlock = item.requiresKey
            ? player.hasKey
            : item.requiresRunes
            ? runesLitCount >= item.requiresRunes
            : true;

          if (dist < 4.5) {
            if (canUnlock) {
              nearestPrompt = '[E] Unlock Ancient Gate';
              if (inputRef.current.interactPressed || dist < 2.3) {
                inputRef.current.interactPressed = false;
                item.locked = false;
                item.col.disabled = true;
                item.mesh.visible = false;
                soundEngine.playUnlock();
                spawnBurst(item.x, item.y, item.z, 0xfbbf24, 28);
              }
            } else {
              nearestPrompt = item.requiresKey
                ? 'Locked: Find the Ancient Key!'
                : `Locked: Activate all ${item.requiresRunes} Symbol Pillars (${runesLitCount}/${item.requiresRunes})`;
            }
          }
        }
      });
      inputRef.current.interactPressed = false;

      // 9. Collectibles Pickup
      collectibleObjs.forEach((c) => {
        if (c.collected) return;
        c.mesh.rotation.y += dt * 2.6;
        c.mesh.position.y = c.baseY + Math.sin(elapsedTotal * 3.5 + c.x) * 0.16;

        const dist = Math.hypot(player.x - c.x, player.z - c.z);
        if (dist < 1.45 && Math.abs(player.y + 0.8 - c.baseY) < 1.9) {
          c.collected = true;
          c.mesh.visible = false;

          if (c.type === 'gold') {
            player.coins += 1;
            soundEngine.playCoin(false);
            spawnBurst(c.x, c.baseY, c.z, 0xfacc15, 8);
          } else if (c.type === 'silver') {
            player.coins += 1;
            soundEngine.playCoin(false);
            spawnBurst(c.x, c.baseY, c.z, 0xe2e8f0, 8);
          } else if (c.type === 'crystal') {
            player.crystals += 1;
            soundEngine.playCoin(true);
            spawnBurst(c.x, c.baseY, c.z, 0x38bdf8, 12);
          } else if (c.type === 'potion') {
            player.hp = Math.min(player.maxHp, player.hp + 40);
            soundEngine.playHeal();
            spawnBurst(c.x, c.baseY, c.z, 0xf43f5e, 14);
          } else if (c.type === 'key') {
            player.hasKey = true;
            soundEngine.playUnlock();
            spawnBurst(c.x, c.baseY, c.z, 0xfbbf24, 20);
          } else if (c.type === 'artifact') {
            player.artifactCollected = true;
            portalCoreMat.opacity = 0.85;
            soundEngine.playUnlock();
            spawnBurst(c.x, c.baseY, c.z, meta.artifactColor, 32);
          }
        }
      });

      // 10. Enemy & Boss AI + Melee Hit Detection
      let activeBoss = null;
      const forwardX = Math.sin(player.yaw);
      const forwardZ = Math.cos(player.yaw);

      enemyObjs.forEach((e) => {
        if (!e.alive) return;

        if (e.hurtTimer > 0) {
          e.hurtTimer = Math.max(0, e.hurtTimer - dt);
          e.bodyMat.emissive.setHex(0xffffff);
          e.bodyMat.emissiveIntensity = 0.8;
        } else {
          e.bodyMat.emissive.setHex(e.isBoss ? 0x331100 : 0x000000);
          e.bodyMat.emissiveIntensity = e.isBoss ? 0.2 : 0;
        }

        const dx = player.x - e.group.position.x;
        const dz = player.z - e.group.position.z;
        const distToPlayer = Math.hypot(dx, dz);
        const aggroRadius = e.isBoss ? 16.5 : 9.5;

        if (e.isBoss && distToPlayer < 22) {
          activeBoss = e;
        }

        // Check Sword Hit from Player
        if (player.attackTimer > 0 && !player.attackHasHitSet.has(e.id)) {
          const hitRange = e.isBoss ? 3.3 : 2.45;
          if (distToPlayer < hitRange && Math.abs(player.y - e.group.position.y) < 2.6) {
            const toEnemyX = dx / Math.max(0.01, distToPlayer);
            const toEnemyZ = dz / Math.max(0.01, distToPlayer);
            const dot = forwardX * toEnemyX + forwardZ * toEnemyZ;
            if (dot > -0.25) {
              player.attackHasHitSet.add(e.id);
              e.hp -= 28;
              e.hurtTimer = 0.18;
              e.updateHealthBar(e.hp, e.maxHp);
              soundEngine.playEnemyHit();
              spawnBurst(e.group.position.x, e.group.position.y + 1.2, e.group.position.z, 0xfbbf24, 14);

              // Knockback enemy
              if (!e.isBoss) {
                e.group.position.x += toEnemyX * 1.4;
                e.group.position.z += toEnemyZ * 1.4;
              }

              if (e.hp <= 0) {
                e.alive = false;
                e.group.visible = false;
                player.enemiesDefeated += 1;
                player.coins += e.isBoss ? 15 : 3;
                spawnBurst(e.group.position.x, e.group.position.y + 1.2, e.group.position.z, 0xef4444, e.isBoss ? 36 : 16);

                if (e.isBoss) {
                  soundEngine.playBossRoar();
                  // Drop the Level's Ancient Artifact!
                  spawnCollectible({
                    id: `artifact_${currentLevelId}`,
                    x: e.group.position.x,
                    y: e.group.position.y + 1.2,
                    z: e.group.position.z,
                    type: 'artifact',
                  });
                }
              }
            }
          }
        }

        if (!e.alive) return;

        // Movement AI (Chase if in aggro radius, otherwise patrol around spawn)
        if (distToPlayer < aggroRadius && !player.dead) {
          const dirX = dx / Math.max(0.01, distToPlayer);
          const dirZ = dz / Math.max(0.01, distToPlayer);
          const moveSpd = e.isBoss ? 4.3 : 3.4;
          const stopDist = e.isBoss ? 2.1 : 1.15;

          if (distToPlayer > stopDist) {
            e.group.position.x += dirX * moveSpd * dt;
            e.group.position.z += dirZ * moveSpd * dt;
          }
          e.group.rotation.y = Math.atan2(dirX, dirZ);

          // Boss Special Shockwave Pulse
          if (e.isBoss) {
            e.specialTimer -= dt;
            if (e.specialTimer <= 0) {
              e.specialTimer = 4.2;
              soundEngine.playBossRoar();
              spawnBurst(e.group.position.x, e.group.position.y + 0.5, e.group.position.z, meta.artifactColor, 26);
              if (distToPlayer < 5.5) {
                damagePlayer(e.dmg, dirX * 11, dirZ * 11);
              }
            }
          }

          // Contact / Melee Attack on Player
          const attackReach = e.isBoss ? 2.45 : 1.35;
          if (distToPlayer < attackReach && Math.abs(player.y - e.group.position.y) < 2.2) {
            damagePlayer(e.dmg, dirX * 8.5, dirZ * 8.5);
          }
        } else {
          // Gentle Patrol
          const patrolX = e.startX + Math.sin(elapsedTotal * 1.3 + e.startZ) * e.patrolR;
          const stepX = patrolX - e.group.position.x;
          e.group.position.x += stepX * dt * 1.5;
          if (Math.abs(stepX) > 0.05) {
            e.group.rotation.y = stepX > 0 ? Math.PI / 2 : -Math.PI / 2;
          }
        }
      });

      // 11. Goal Portal Check (Completes Level once Artifact is claimed!)
      portalRing.rotation.z += dt * 1.8;
      const portalDist = Math.hypot(player.x - levelData.portal.x, player.z - levelData.portal.z);
      if (portalDist < 2.6 && Math.abs(player.y - levelData.portal.y) < 3.0 && !player.victory) {
        if (player.artifactCollected) {
          player.victory = true;
          soundEngine.playVictory();
          spawnBurst(levelData.portal.x, levelData.portal.y + 2, levelData.portal.z, 0xfbbf24, 40);

          const stars = player.hp >= 75 && player.coins >= 15 ? 3 : player.coins >= 8 ? 2 : 1;
          const levelScore = player.coins * 50 + player.crystals * 120 + player.enemiesDefeated * 100 + stars * 250;

          setSaveData((prev) => {
            const nextArtifacts = [...prev.artifacts];
            nextArtifacts[currentLevelId - 1] = true;
            const nextStars = [...prev.levelStars];
            nextStars[currentLevelId - 1] = Math.max(nextStars[currentLevelId - 1], stars);
            const nextUnlocked = Math.min(5, Math.max(prev.unlockedLevel, currentLevelId + 1));

            const updated = {
              ...prev,
              unlockedLevel: nextUnlocked,
              lastLevel: currentLevelId < 5 ? currentLevelId + 1 : 5,
              totalCoins: prev.totalCoins + player.coins,
              totalCrystals: prev.totalCrystals + player.crystals,
              totalScore: prev.totalScore + levelScore,
              artifacts: nextArtifacts,
              levelStars: nextStars,
            };
            persistSaveData(updated);
            return updated;
          });

          setLevelSummary({
            coins: player.coins,
            enemiesDefeated: player.enemiesDefeated,
            treasuresFound: player.treasuresFound,
            timeSeconds: Math.floor(elapsedTotal),
            stars,
            artifactName: meta.artifactName,
          });

          setTimeout(() => {
            setScreen(currentLevelId === 5 ? 'victory' : 'level_complete');
          }, 600);
        } else {
          nearestPrompt = `Portal Sealed: Defeat ${meta.bossName} & claim ${meta.artifactName}!`;
        }
      }

      // 12. Update Particles
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.life -= dt;
        p.vy -= 14 * dt;
        p.mesh.position.x += p.vx * dt;
        p.mesh.position.y += p.vy * dt;
        p.mesh.position.z += p.vz * dt;
        p.mesh.scale.setScalar(Math.max(0.01, p.life * 1.5));
        if (p.life <= 0) {
          scene.remove(p.mesh);
          particles.splice(i, 1);
        }
      }

      // 13. Third-Person Smooth Camera with Ground/Wall Collision Avoidance
      const targetLook = new THREE.Vector3(player.x, player.y + 1.45, player.z);
      const horizDist = Math.cos(camState.pitch) * camState.distance;
      const vertDist = Math.sin(camState.pitch) * camState.distance;
      let desiredCamX = targetLook.x + Math.sin(camState.yaw) * horizDist;
      let desiredCamY = targetLook.y + vertDist;
      let desiredCamZ = targetLook.z + Math.cos(camState.yaw) * horizDist;

      // Prevent camera from clipping below sea floor or inside platforms
      desiredCamY = Math.max(meta.waterY + 1.2, desiredCamY);
      for (let i = 0; i < colliders.length; i++) {
        const c = colliders[i];
        if (c.disabled) continue;
        if (
          desiredCamX > c.minX - 0.4 &&
          desiredCamX < c.maxX + 0.4 &&
          desiredCamZ > c.minZ - 0.4 &&
          desiredCamZ < c.maxZ + 0.4 &&
          desiredCamY < c.maxY + 0.6 &&
          desiredCamY > c.minY - 0.4
        ) {
          desiredCamY = c.maxY + 0.75;
        }
      }

      camState.curPos.lerp(new THREE.Vector3(desiredCamX, desiredCamY, desiredCamZ), Math.min(1, 10 * dt));
      camera.position.copy(camState.curPos);
      camera.lookAt(targetLook);

      // Update Directional Shadow Light to follow player
      dirLight.position.set(player.x + 22, player.y + 42, player.z + 18);
      dirLight.target.position.set(player.x, player.y, player.z);
      dirLight.target.updateMatrixWorld();

      // 14. Throttled HUD Sync (15Hz)
      hudSyncTimer += dt;
      if (hudSyncTimer >= 0.065) {
        hudSyncTimer = 0;
        let objectiveText = meta.description;
        if (player.artifactCollected) {
          objectiveText = `Artifact claimed! Enter the Golden Portal ahead!`;
        } else if (activeBoss) {
          objectiveText = `Defeat ${activeBoss.name} to claim the ${meta.artifactName}!`;
        } else if (runesTotalCount > 0 && runesLitCount < runesTotalCount) {
          objectiveText = `Activate Symbol Pillars (${runesLitCount}/${runesTotalCount}) to open the Gate`;
        } else if (levelData.interactables.some((i) => i.requiresKey) && !player.hasKey) {
          objectiveText = `Explore and find the Ancient Key to unlock the Gate`;
        }

        const miniEntities = [];
        enemyObjs.forEach((e) => {
          if (e.alive) miniEntities.push({ x: e.group.position.x, z: e.group.position.z, type: e.isBoss ? 'boss' : 'enemy' });
        });
        collectibleObjs.forEach((c) => {
          if (!c.collected && (c.type === 'key' || c.type === 'artifact')) {
            miniEntities.push({ x: c.x, z: c.z, type: 'key' });
          }
        });
        miniEntities.push({ x: levelData.portal.x, z: levelData.portal.z, type: 'portal' });

        setHud({
          hp: Math.ceil(player.hp),
          maxHp: player.maxHp,
          coins: player.coins,
          crystals: player.crystals,
          hasKey: player.hasKey,
          runesLit: runesLitCount,
          runesRequired: runesTotalCount,
          bossHp: activeBoss ? Math.max(0, activeBoss.hp) : 0,
          bossMaxHp: activeBoss ? activeBoss.maxHp : 0,
          bossName: activeBoss ? activeBoss.name : '',
          bossActive: Boolean(activeBoss),
          objective: objectiveText,
          interactPrompt: nearestPrompt,
          fps: currentFps,
          elapsedTime: Math.floor(elapsedTotal),
          playerPos: { x: player.x, z: player.z },
          miniMapEntities: miniEntities,
        });
      }

      renderer.render(scene, camera);
    };

    animFrameId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(animFrameId);
      domEl.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      domEl.removeEventListener('wheel', onWheel);
      window.removeEventListener('resize', onResize);
      renderer.dispose();
    };
  }, [currentLevelId, levelInstanceKey, screen, saveData.settings.graphicsQuality, saveData.settings.cameraSensitivity]);

  // ==========================================================================
  // 8. VIRTUAL ANALOG JOYSTICK & CAMERA SWIPE HANDLERS (MOBILE ANDROID)
  // ==========================================================================
  const joyTouchIdRef = useRef(null);
  const joyOriginRef = useRef({ x: 0, y: 0 });
  const camTouchIdRef = useRef(null);
  const camLastTouchRef = useRef({ x: 0, y: 0 });

  const handleJoyStart = (e) => {
    e.stopPropagation();
    soundEngine.unlock();
    const touch = e.changedTouches[0];
    joyTouchIdRef.current = touch.identifier;
    joyOriginRef.current = { x: touch.clientX, y: touch.clientY };
    setJoystickVisual({ active: true, dx: 0, dy: 0 });
  };

  const handleJoyMove = (e) => {
    e.stopPropagation();
    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      if (t.identifier === joyTouchIdRef.current) {
        const maxR = 44 * saveData.settings.controlScale;
        const rawDx = t.clientX - joyOriginRef.current.x;
        const rawDy = t.clientY - joyOriginRef.current.y;
        const dist = Math.hypot(rawDx, rawDy);
        const clamped = Math.min(maxR, dist);
        const angle = Math.atan2(rawDy, rawDx);
        const dx = Math.cos(angle) * clamped;
        const dy = Math.sin(angle) * clamped;

        setJoystickVisual({ active: true, dx, dy });
        inputRef.current.right = dx / maxR;
        inputRef.current.forward = -dy / maxR;
      }
    }
  };

  const handleJoyEnd = (e) => {
    e.stopPropagation();
    for (let i = 0; i < e.changedTouches.length; i++) {
      if (e.changedTouches[i].identifier === joyTouchIdRef.current) {
        joyTouchIdRef.current = null;
        setJoystickVisual({ active: false, dx: 0, dy: 0 });
        inputRef.current.right = 0;
        inputRef.current.forward = 0;
      }
    }
  };

  const handleCamTouchStart = (e) => {
    soundEngine.unlock();
    if (camTouchIdRef.current !== null) return;
    const t = e.changedTouches[0];
    camTouchIdRef.current = t.identifier;
    camLastTouchRef.current = { x: t.clientX, y: t.clientY };
  };

  const handleCamTouchMove = (e) => {
    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      if (t.identifier === camTouchIdRef.current) {
        const dx = t.clientX - camLastTouchRef.current.x;
        const dy = t.clientY - camLastTouchRef.current.y;
        camLastTouchRef.current = { x: t.clientX, y: t.clientY };
        inputRef.current.camYawDelta += dx * 0.0075;
        inputRef.current.camPitchDelta += dy * 0.0065;
      }
    }
  };

  const handleCamTouchEnd = (e) => {
    for (let i = 0; i < e.changedTouches.length; i++) {
      if (e.changedTouches[i].identifier === camTouchIdRef.current) {
        camTouchIdRef.current = null;
      }
    }
  };

  const currentMeta = LEVEL_METADATA[currentLevelId - 1];
  const artifactsCollectedCount = saveData.artifacts.filter(Boolean).length;
  const ctrlScale = saveData.settings.controlScale;

  // ==========================================================================
  // 9. FANTASY UI RENDERING
  // ==========================================================================
  return (
    <div
      className="relative w-screen h-screen overflow-hidden select-none bg-slate-950 text-slate-100 font-sans"
      style={{ touchAction: 'none' }}
    >
      {/* 3D CANVAS VIEWPORT */}
      <div
        ref={mountRef}
        className={`absolute inset-0 w-full h-full ${screen === 'playing' || screen === 'paused' ? 'block' : 'hidden'}`}
      />

      {/* LOADING OVERLAY */}
      {isLoadingScene && (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-slate-950/95 backdrop-blur-md">
          <div className="w-16 h-16 border-4 border-amber-400 border-t-transparent rounded-full animate-spin mb-4" />
          <p className="text-xl font-bold tracking-widest text-amber-300 uppercase">Entering {currentMeta.name}...</p>
          <p className="text-sm text-slate-400 mt-1">{currentMeta.subtitle}</p>
        </div>
      )}

      {/* ==================================================================== */}
      {/* IN-GAME HUD & MOBILE CONTROLS */}
      {/* ==================================================================== */}
      {screen === 'playing' && (
        <>
          {/* Right-side Touch Camera Drag Zone (Behind buttons) */}
          <div
            className="absolute top-0 right-0 w-1/2 h-full z-10"
            onTouchStart={handleCamTouchStart}
            onTouchMove={handleCamTouchMove}
            onTouchEnd={handleCamTouchEnd}
          />

          {/* TOP-LEFT: Health, Coins, Crystals, Key */}
          <div className="absolute top-3 left-3 z-20 flex flex-col gap-2 pointer-events-none">
            <div className="bg-slate-900/80 backdrop-blur-md border border-amber-500/30 rounded-2xl p-3 shadow-xl min-w-[210px] sm:min-w-[250px]">
              <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-amber-300 mb-1">
                <span>Arka — Vitality</span>
                <span>
                  {hud.hp} / {hud.maxHp}
                </span>
              </div>
              <div className="w-full h-3.5 bg-slate-800 rounded-full overflow-hidden border border-slate-700">
                <div
                  className="h-full transition-all duration-150 rounded-full"
                  style={{
                    width: `${(hud.hp / hud.maxHp) * 100}%`,
                    background:
                      hud.hp > 50
                        ? 'linear-gradient(90deg, #10b981, #34d399)'
                        : hud.hp > 25
                        ? 'linear-gradient(90deg, #f59e0b, #fbbf24)'
                        : 'linear-gradient(90deg, #dc2626, #f87171)',
                  }}
                />
              </div>

              <div className="flex items-center gap-3 mt-2.5 text-xs sm:text-sm font-bold">
                <div className="flex items-center gap-1.5 bg-amber-500/15 border border-amber-400/30 px-2.5 py-1 rounded-lg text-amber-300">
                  <span>🪙</span>
                  <span>{hud.coins}</span>
                </div>
                <div className="flex items-center gap-1.5 bg-sky-500/15 border border-sky-400/30 px-2.5 py-1 rounded-lg text-sky-300">
                  <span>💎</span>
                  <span>{hud.crystals}</span>
                </div>
                {hud.hasKey && (
                  <div className="flex items-center gap-1 bg-yellow-400/20 border border-yellow-300/50 px-2 py-1 rounded-lg text-yellow-200 animate-pulse">
                    <span>🗝️ Key</span>
                  </div>
                )}
              </div>
            </div>

            {/* Level & Mission Objective Tracker */}
            <div className="bg-slate-900/75 backdrop-blur-md border border-slate-700/70 rounded-xl px-3 py-2 max-w-[260px] sm:max-w-[320px] shadow-lg">
              <div className="text-[11px] font-extrabold uppercase tracking-widest text-emerald-400">
                Level {currentLevelId}: {currentMeta.name}
              </div>
              <div className="text-xs text-slate-200 mt-0.5 leading-snug">{hud.objective}</div>
            </div>
          </div>

          {/* TOP-CENTER: Boss Health Bar (When Boss Engaged) */}
          {hud.bossActive && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 w-[86%] max-w-md bg-slate-950/85 backdrop-blur-md border border-red-500/50 rounded-2xl p-3 shadow-2xl pointer-events-none">
              <div className="flex justify-between items-center text-xs font-extrabold uppercase tracking-widest text-red-400 mb-1">
                <span>⚔️ BOSS: {hud.bossName}</span>
                <span>
                  {hud.bossHp} / {hud.bossMaxHp}
                </span>
              </div>
              <div className="w-full h-3.5 bg-slate-900 rounded-full overflow-hidden border border-red-900">
                <div
                  className="h-full bg-gradient-to-r from-red-600 via-orange-500 to-amber-400 transition-all duration-150"
                  style={{ width: `${(hud.bossHp / Math.max(1, hud.bossMaxHp)) * 100}%` }}
                />
              </div>
            </div>
          )}

          {/* TOP-RIGHT: Radar Mini-Map, FPS & Pause Button */}
          <div className="absolute top-3 right-3 z-20 flex items-start gap-2.5">
            {/* Circular Radar Mini-Map */}
            <div className="hidden sm:flex flex-col items-center">
              <div className="relative w-24 h-24 rounded-full bg-slate-900/85 border-2 border-amber-400/50 shadow-xl overflow-hidden backdrop-blur-md">
                <div className="absolute inset-0 border border-slate-700/50 rounded-full scale-50" />
                {/* Player center dot */}
                <div className="absolute top-1/2 left-1/2 w-2.5 h-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-sky-400 shadow-[0_0_8px_#38bdf8]" />
                {hud.miniMapEntities.map((ent, idx) => {
                  const relX = (ent.x - hud.playerPos.x) * 1.1;
                  const relZ = (ent.z - hud.playerPos.z) * 1.1;
                  const dist = Math.hypot(relX, relZ);
                  const clamped = Math.min(40, dist);
                  const ang = Math.atan2(relZ, relX);
                  const px = 48 + Math.cos(ang) * clamped;
                  const py = 48 + Math.sin(ang) * clamped;
                  const color =
                    ent.type === 'boss'
                      ? 'bg-red-500 w-3 h-3'
                      : ent.type === 'enemy'
                      ? 'bg-orange-400 w-2 h-2'
                      : ent.type === 'portal'
                      ? 'bg-emerald-400 w-2.5 h-2.5'
                      : 'bg-amber-300 w-2 h-2';
                  return (
                    <div
                      key={idx}
                      className={`absolute rounded-full -translate-x-1/2 -translate-y-1/2 ${color}`}
                      style={{ left: `${px}px`, top: `${py}px` }}
                    />
                  );
                })}
              </div>
              <span className="text-[10px] font-mono text-slate-400 mt-1">
                {hud.fps} FPS • {hud.elapsedTime}s
              </span>
            </div>

            <button
              onClick={() => {
                soundEngine.unlock();
                setScreen('paused');
              }}
              className="p-3 rounded-2xl bg-slate-900/85 hover:bg-slate-800 border border-amber-400/40 text-amber-300 font-bold shadow-lg active:scale-95 transition"
              aria-label="Pause Game"
            >
              ⏸️
            </button>
          </div>

          {/* CENTER-BOTTOM CONTEXTUAL INTERACT PROMPT */}
          {hud.interactPrompt && (
            <div className="absolute bottom-36 sm:bottom-24 left-1/2 -translate-x-1/2 z-20 pointer-events-none">
              <div className="px-4 py-2 rounded-full bg-slate-900/90 border border-amber-400 text-amber-200 text-xs sm:text-sm font-bold shadow-xl animate-bounce">
                {hud.interactPrompt}
              </div>
            </div>
          )}

          {/* DESKTOP CONTROLS HINT BAR */}
          {!isTouchDevice && (
            <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 pointer-events-none bg-slate-900/70 backdrop-blur-md border border-slate-700/60 px-4 py-1.5 rounded-full text-[11px] text-slate-300 flex gap-4">
              <span>
                <b className="text-amber-300">WASD/Arrows</b> Move
              </span>
              <span>
                <b className="text-amber-300">Shift</b> Run
              </span>
              <span>
                <b className="text-amber-300">Space</b> Jump
              </span>
              <span>
                <b className="text-amber-300">J</b> Sword Attack
              </span>
              <span>
                <b className="text-amber-300">E</b> Interact
              </span>
              <span>
                <b className="text-amber-300">Drag Mouse</b> Camera
              </span>
            </div>
          )}

          {/* ANDROID / MOBILE VIRTUAL CONTROLS */}
          {isTouchDevice && (
            <>
              {/* Left Virtual Analog Joystick */}
              <div
                onTouchStart={handleJoyStart}
                onTouchMove={handleJoyMove}
                onTouchEnd={handleJoyEnd}
                style={{
                  width: `${124 * ctrlScale}px`,
                  height: `${124 * ctrlScale}px`,
                }}
                className="absolute bottom-6 left-6 z-30 rounded-full bg-slate-900/55 border-2 border-amber-400/40 backdrop-blur-sm flex items-center justify-center"
              >
                <div
                  style={{
                    width: `${52 * ctrlScale}px`,
                    height: `${52 * ctrlScale}px`,
                    transform: `translate(${joystickVisual.dx}px, ${joystickVisual.dy}px)`,
                  }}
                  className="rounded-full bg-gradient-to-br from-amber-300 to-amber-500 shadow-lg border-2 border-white/70 pointer-events-none"
                />
              </div>

              {/* Right Multi-Touch Action Buttons */}
              <div
                style={{ transform: `scale(${ctrlScale})`, transformOrigin: 'bottom right' }}
                className="absolute bottom-6 right-5 z-30 flex flex-col items-end gap-3"
              >
                <div className="flex gap-3">
                  <button
                    onTouchStart={(e) => {
                      e.stopPropagation();
                      soundEngine.unlock();
                      setRunToggleMobile((r) => !r);
                    }}
                    className={`w-14 h-14 rounded-full font-extrabold text-xs border-2 shadow-lg flex items-center justify-center ${
                      runToggleMobile
                        ? 'bg-emerald-500 border-white text-slate-950'
                        : 'bg-slate-900/75 border-emerald-400/50 text-emerald-300'
                    }`}
                  >
                    RUN
                  </button>
                  <button
                    onTouchStart={(e) => {
                      e.stopPropagation();
                      soundEngine.unlock();
                      inputRef.current.interactPressed = true;
                    }}
                    className="w-14 h-14 rounded-full bg-amber-500/85 active:bg-amber-400 border-2 border-amber-200 text-slate-950 font-extrabold text-xs shadow-lg flex items-center justify-center"
                  >
                    USE
                  </button>
                </div>

                <div className="flex gap-3.5">
                  <button
                    onTouchStart={(e) => {
                      e.stopPropagation();
                      soundEngine.unlock();
                      inputRef.current.attackPressed = true;
                    }}
                    className="w-16 h-16 rounded-full bg-gradient-to-br from-rose-500 to-red-700 active:scale-90 border-2 border-rose-200 text-white font-extrabold text-xs shadow-xl flex flex-col items-center justify-center"
                  >
                    <span className="text-base">⚔️</span>
                    <span>ATK</span>
                  </button>
                  <button
                    onTouchStart={(e) => {
                      e.stopPropagation();
                      soundEngine.unlock();
                      inputRef.current.jumpPressed = true;
                    }}
                    className="w-16 h-16 rounded-full bg-gradient-to-br from-sky-400 to-blue-600 active:scale-90 border-2 border-sky-100 text-white font-extrabold text-xs shadow-xl flex flex-col items-center justify-center"
                  >
                    <span className="text-base">⬆️</span>
                    <span>JUMP</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </>
      )}

      {/* ==================================================================== */}
      {/* MAIN MENU SCREEN */}
      {/* ==================================================================== */}
      {screen === 'menu' && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center p-4 bg-[radial-gradient(ellipse_at_top,_#1e1b4b_0%,_#090d16_75%)] overflow-y-auto">
          {/* Decorative Fantasy Emblem */}
          <div className="text-center max-w-xl mb-6">
            <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-amber-500/15 border border-amber-400/40 text-amber-300 text-xs font-bold uppercase tracking-widest mb-3">
              <span>✨ 3D Fantasy Action Adventure</span>
            </div>
            <h1 className="text-4xl sm:text-6xl font-black tracking-tight text-transparent bg-clip-text bg-gradient-to-b from-amber-200 via-amber-400 to-orange-500 drop-shadow-[0_4px_24px_rgba(245,158,11,0.35)]">
              LEGEND OF THE LOST WORLD
            </h1>
            <p className="text-slate-300 text-xs sm:text-sm mt-2">
              Guide <span className="text-sky-300 font-bold">ARKA</span> across 5 enchanted realms, defeat ancient guardians, and unite the 5 Relics.
            </p>

            {/* Collected Artifacts Strip */}
            <div className="flex items-center justify-center gap-2.5 mt-4">
              {LEVEL_METADATA.map((lvl, idx) => {
                const owned = saveData.artifacts[idx];
                return (
                  <div
                    key={lvl.id}
                    title={lvl.artifactName}
                    className={`px-2.5 py-1 rounded-lg border text-xs font-bold flex items-center gap-1 ${
                      owned
                        ? 'bg-amber-500/20 border-amber-400 text-amber-200 shadow-[0_0_12px_rgba(251,191,36,0.3)]'
                        : 'bg-slate-900/80 border-slate-800 text-slate-500'
                    }`}
                  >
                    <span>{owned ? '🔮' : '🔒'}</span>
                    <span className="hidden sm:inline">{lvl.artifactName}</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Menu Action Buttons */}
          <div className="w-full max-w-sm flex flex-col gap-3">
            <button
              onClick={handleNewGame}
              className="w-full py-3.5 px-6 rounded-2xl bg-gradient-to-r from-amber-400 via-amber-500 to-orange-500 hover:brightness-110 active:scale-[0.98] text-slate-950 font-black text-base tracking-wide shadow-[0_8px_25px_rgba(245,158,11,0.35)] transition"
            >
              ⚔️ NEW GAME
            </button>

            <button
              onClick={handleContinueGame}
              className="w-full py-3 px-6 rounded-2xl bg-slate-800/90 hover:bg-slate-700 border border-amber-400/40 text-amber-200 font-bold text-sm tracking-wide shadow-lg transition flex items-center justify-between"
            >
              <span>🧭 CONTINUE ADVENTURE</span>
              <span className="text-xs bg-amber-500/20 px-2.5 py-0.5 rounded-full text-amber-300">
                Level {saveData.lastLevel}
              </span>
            </button>

            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => {
                  soundEngine.unlock();
                  setActiveModal('levels');
                }}
                className="py-3 px-4 rounded-2xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-slate-100 font-bold text-sm transition"
              >
                🗺️ Level Select
              </button>
              <button
                onClick={() => {
                  soundEngine.unlock();
                  setActiveModal('settings');
                }}
                className="py-3 px-4 rounded-2xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-slate-100 font-bold text-sm transition"
              >
                ⚙️ Settings
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => setActiveModal('howto')}
                className="py-2.5 px-4 rounded-xl bg-slate-900/70 hover:bg-slate-800 border border-slate-800 text-slate-300 font-semibold text-xs transition"
              >
                📖 How to Play
              </button>
              <button
                onClick={() => setActiveModal('credits')}
                className="py-2.5 px-4 rounded-xl bg-slate-900/70 hover:bg-slate-800 border border-slate-800 text-slate-300 font-semibold text-xs transition"
              >
                🏆 Credits & Stats
              </button>
            </div>
          </div>

          {/* Player Lifetime Summary Bar */}
          <div className="mt-6 flex flex-wrap justify-center gap-4 text-xs text-slate-400">
            <span>
              Total Score: <b className="text-amber-300">{saveData.totalScore}</b>
            </span>
            <span>•</span>
            <span>
              Coins: <b className="text-amber-300">{saveData.totalCoins}</b>
            </span>
            <span>•</span>
            <span>
              Crystals: <b className="text-sky-300">{saveData.totalCrystals}</b>
            </span>
            <span>•</span>
            <span>
              Artifacts: <b className="text-emerald-300">{artifactsCollectedCount}/5</b>
            </span>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* PAUSE MENU OVERLAY */}
      {/* ==================================================================== */}
      {screen === 'paused' && !activeModal && (
        <div className="absolute inset-0 z-40 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-md">
          <div className="w-full max-w-sm bg-slate-900 border border-amber-400/40 rounded-3xl p-6 shadow-2xl flex flex-col gap-3">
            <h2 className="text-2xl font-black text-center text-amber-300 tracking-wide mb-2">GAME PAUSED</h2>
            <button
              onClick={() => setScreen('playing')}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 text-slate-950 font-extrabold text-sm shadow-lg"
            >
              ▶️ RESUME GAME
            </button>
            <button
              onClick={() => engineCmdRef.current.respawnAtCheckpoint && engineCmdRef.current.respawnAtCheckpoint()}
              className="w-full py-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-100 font-bold text-sm"
            >
              🚩 Restart Checkpoint
            </button>
            <button
              onClick={() => startLevel(currentLevelId)}
              className="w-full py-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-100 font-bold text-sm"
            >
              🔄 Restart Level
            </button>
            <button
              onClick={() => setActiveModal('settings')}
              className="w-full py-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-100 font-bold text-sm"
            >
              ⚙️ Settings
            </button>
            <button
              onClick={() => {
                setScreen('menu');
                soundEngine.startMusic(0);
              }}
              className="w-full py-3 rounded-xl bg-rose-950/80 hover:bg-rose-900 border border-rose-700/50 text-rose-200 font-bold text-sm"
            >
              🏠 Main Menu
            </button>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* LEVEL COMPLETED SCREEN */}
      {/* ==================================================================== */}
      {screen === 'level_complete' && (
        <div className="absolute inset-0 z-40 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md">
          <div className="w-full max-w-md bg-slate-900 border-2 border-amber-400/60 rounded-3xl p-6 shadow-2xl text-center">
            <div className="text-xs font-extrabold uppercase tracking-widest text-emerald-400">Realm Cleared!</div>
            <h2 className="text-3xl font-black text-amber-300 mt-1">LEVEL {currentLevelId} COMPLETED</h2>

            {/* Star Rating */}
            <div className="flex justify-center gap-2 text-3xl my-4">
              {[1, 2, 3].map((s) => (
                <span key={s} className={s <= levelSummary.stars ? 'drop-shadow-[0_0_10px_#fbbf24]' : 'opacity-25'}>
                  ⭐
                </span>
              ))}
            </div>

            <div className="bg-amber-500/15 border border-amber-400/40 rounded-xl py-2 px-3 mb-4 text-sm font-bold text-amber-200">
              🔮 Artifact Acquired: {levelSummary.artifactName}
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-left text-xs sm:text-sm bg-slate-950/70 p-4 rounded-2xl border border-slate-800 mb-5">
              <div className="text-slate-400">Coins Collected:</div>
              <div className="font-bold text-amber-300 text-right">🪙 {levelSummary.coins}</div>
              <div className="text-slate-400">Enemies Defeated:</div>
              <div className="font-bold text-rose-300 text-right">⚔️ {levelSummary.enemiesDefeated}</div>
              <div className="text-slate-400">Treasures Found:</div>
              <div className="font-bold text-sky-300 text-right">💎 {levelSummary.treasuresFound}</div>
              <div className="text-slate-400">Completion Time:</div>
              <div className="font-bold text-emerald-300 text-right">⏱️ {levelSummary.timeSeconds}s</div>
            </div>

            <div className="flex flex-col gap-2.5">
              <button
                onClick={() => startLevel(Math.min(5, currentLevelId + 1))}
                className="w-full py-3.5 rounded-xl bg-gradient-to-r from-amber-400 to-orange-500 text-slate-950 font-black text-sm shadow-lg"
              >
                NEXT LEVEL: {LEVEL_METADATA[Math.min(4, currentLevelId)].name} ➡️
              </button>
              <button
                onClick={() => startLevel(currentLevelId)}
                className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs"
              >
                🔄 Replay Level
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* GAME OVER SCREEN */}
      {/* ==================================================================== */}
      {screen === 'gameover' && (
        <div className="absolute inset-0 z-40 flex items-center justify-center p-4 bg-red-950/85 backdrop-blur-md">
          <div className="w-full max-w-sm bg-slate-900 border-2 border-red-500/60 rounded-3xl p-6 shadow-2xl text-center">
            <div className="text-4xl mb-2">💀</div>
            <h2 className="text-3xl font-black text-red-400 tracking-wide">GAME OVER</h2>
            <p className="text-xs text-slate-300 mt-1">Arka fell in {currentMeta.name}, but the quest endures.</p>

            <div className="my-5 bg-slate-950/75 rounded-2xl p-4 border border-slate-800 text-sm">
              <div className="flex justify-between mb-1">
                <span className="text-slate-400">Total Adventure Score</span>
                <span className="font-bold text-amber-300">{saveData.totalScore}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Session Coins</span>
                <span className="font-bold text-amber-300">{hud.coins}</span>
              </div>
            </div>

            <div className="flex flex-col gap-2.5">
              <button
                onClick={() => engineCmdRef.current.respawnAtCheckpoint && engineCmdRef.current.respawnAtCheckpoint()}
                className="w-full py-3.5 rounded-xl bg-gradient-to-r from-amber-400 to-orange-500 text-slate-950 font-black text-sm shadow-lg"
              >
                🚩 RETRY FROM CHECKPOINT
              </button>
              <button
                onClick={() => startLevel(currentLevelId)}
                className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs"
              >
                🔄 Restart Entire Level
              </button>
              <button
                onClick={() => {
                  setScreen('menu');
                  soundEngine.startMusic(0);
                }}
                className="w-full py-2.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-slate-400 font-bold text-xs"
              >
                🏠 Return to Main Menu
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* FINAL VICTORY SCREEN (ALL 5 ARTIFACTS UNITED) */}
      {/* ==================================================================== */}
      {screen === 'victory' && (
        <div className="absolute inset-0 z-40 flex items-center justify-center p-4 bg-[radial-gradient(circle_at_center,_#312e81_0%,_#090d16_85%)] backdrop-blur-md">
          <div className="w-full max-w-md bg-slate-900/95 border-2 border-amber-400 rounded-3xl p-6 shadow-[0_0_50px_rgba(251,191,36,0.4)] text-center">
            <div className="text-5xl mb-2 animate-bounce">👑</div>
            <div className="text-xs font-extrabold uppercase tracking-widest text-purple-300">The Lost World Awakens</div>
            <h2 className="text-3xl font-black text-transparent bg-clip-text bg-gradient-to-r from-amber-200 via-yellow-400 to-purple-300 mt-1">
              LEGENDARY VICTORY!
            </h2>
            <p className="text-xs text-slate-300 mt-2">
              Arka defeated The Ancient King and united all five primordial artifacts!
            </p>

            <div className="my-5 bg-slate-950/80 rounded-2xl p-4 border border-amber-500/30 text-sm space-y-2">
              <div className="flex justify-between">
                <span className="text-slate-400">Final Total Score</span>
                <span className="font-black text-amber-300">{saveData.totalScore}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Artifacts United</span>
                <span className="font-bold text-purple-300">5 / 5 Relics</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Realms Conquered</span>
                <span className="font-bold text-emerald-300">5 / 5 Levels</span>
              </div>
            </div>

            <button
              onClick={() => {
                setScreen('menu');
                soundEngine.startMusic(0);
              }}
              className="w-full py-3.5 rounded-xl bg-gradient-to-r from-amber-400 via-amber-500 to-purple-500 text-slate-950 font-black text-sm shadow-xl"
            >
              ✨ PLAY AGAIN / MAIN MENU
            </button>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODALS: LEVEL SELECT, SETTINGS, HOW TO PLAY, CREDITS, RESET CONFIRM */}
      {/* ==================================================================== */}
      {activeModal === 'levels' && (
        <div className="absolute inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md">
          <div className="w-full max-w-2xl bg-slate-900 border border-amber-400/40 rounded-3xl p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-2xl font-black text-amber-300">🗺️ SELECT REALM</h2>
              <button
                onClick={() => setActiveModal(null)}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-sm font-bold"
              >
                ✕ Close
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {LEVEL_METADATA.map((lvl, idx) => {
                const unlocked = lvl.id <= saveData.unlockedLevel;
                const stars = saveData.levelStars[idx] || 0;
                return (
                  <button
                    key={lvl.id}
                    disabled={!unlocked}
                    onClick={() => startLevel(lvl.id)}
                    className={`p-4 rounded-2xl border text-left transition ${
                      unlocked
                        ? 'bg-slate-800/90 hover:bg-slate-800 border-amber-400/40 cursor-pointer'
                        : 'bg-slate-950/70 border-slate-800 opacity-55 cursor-not-allowed'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-extrabold uppercase text-amber-400">Level {lvl.id}</span>
                      <span className="text-xs">{unlocked ? '⭐'.repeat(stars) || 'Unlocked' : '🔒 Locked'}</span>
                    </div>
                    <div className="text-base font-black text-white mt-1">{lvl.name}</div>
                    <div className="text-xs text-slate-400 mt-0.5">{lvl.subtitle}</div>
                    <div className="text-[11px] text-emerald-300 mt-2">
                      Boss: {lvl.bossName} • Relic: {lvl.artifactName}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {activeModal === 'settings' && (
        <div className="absolute inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md">
          <div className="w-full max-w-md bg-slate-900 border border-amber-400/40 rounded-3xl p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-2xl font-black text-amber-300">⚙️ SETTINGS</h2>
              <button
                onClick={() => setActiveModal(null)}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-sm font-bold"
              >
                ✕ Done
              </button>
            </div>

            <div className="space-y-4 text-sm">
              {/* Graphics Quality */}
              <div>
                <label className="block text-xs font-bold uppercase text-slate-400 mb-1.5">
                  Graphics Quality (Performance)
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {['low', 'medium', 'high'].map((q) => (
                    <button
                      key={q}
                      onClick={() => updateSettings({ graphicsQuality: q })}
                      className={`py-2 rounded-xl font-bold uppercase text-xs border ${
                        saveData.settings.graphicsQuality === q
                          ? 'bg-amber-400 text-slate-950 border-amber-300'
                          : 'bg-slate-800 text-slate-300 border-slate-700'
                      }`}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>

              {/* Audio Controls */}
              <div className="flex items-center justify-between pt-1">
                <span className="font-bold text-slate-200">Audio Output</span>
                <button
                  onClick={() => updateSettings({ muted: !saveData.settings.muted })}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold ${
                    saveData.settings.muted ? 'bg-rose-600 text-white' : 'bg-emerald-600 text-white'
                  }`}
                >
                  {saveData.settings.muted ? '🔇 Muted' : '🔊 Active'}
                </button>
              </div>

              <div>
                <div className="flex justify-between text-xs text-slate-300 mb-1">
                  <span>Master Volume</span>
                  <span>{Math.round(saveData.settings.masterVolume * 100)}%</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={saveData.settings.masterVolume}
                  onChange={(e) => updateSettings({ masterVolume: parseFloat(e.target.value) })}
                  className="w-full accent-amber-400"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs text-slate-300 mb-1">
                  <span>Music Volume</span>
                  <span>{Math.round(saveData.settings.musicVolume * 100)}%</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={saveData.settings.musicVolume}
                  onChange={(e) => updateSettings({ musicVolume: parseFloat(e.target.value) })}
                  className="w-full accent-amber-400"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs text-slate-300 mb-1">
                  <span>SFX Volume</span>
                  <span>{Math.round(saveData.settings.sfxVolume * 100)}%</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={saveData.settings.sfxVolume}
                  onChange={(e) => updateSettings({ sfxVolume: parseFloat(e.target.value) })}
                  className="w-full accent-amber-400"
                />
              </div>

              {/* Camera Sensitivity & Mobile Control Scale */}
              <div>
                <div className="flex justify-between text-xs text-slate-300 mb-1">
                  <span>Camera Sensitivity</span>
                  <span>{saveData.settings.cameraSensitivity.toFixed(1)}x</span>
                </div>
                <input
                  type="range"
                  min="0.4"
                  max="2.2"
                  step="0.1"
                  value={saveData.settings.cameraSensitivity}
                  onChange={(e) => updateSettings({ cameraSensitivity: parseFloat(e.target.value) })}
                  className="w-full accent-sky-400"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs text-slate-300 mb-1">
                  <span>Mobile Touch Controls Size</span>
                  <span>{Math.round(saveData.settings.controlScale * 100)}%</span>
                </div>
                <input
                  type="range"
                  min="0.75"
                  max="1.35"
                  step="0.05"
                  value={saveData.settings.controlScale}
                  onChange={(e) => updateSettings({ controlScale: parseFloat(e.target.value) })}
                  className="w-full accent-sky-400"
                />
              </div>

              {/* Reset Progress */}
              <div className="pt-3 border-t border-slate-800">
                <button
                  onClick={() => setActiveModal('confirm_reset')}
                  className="w-full py-2.5 rounded-xl bg-rose-950 hover:bg-rose-900 border border-rose-700/60 text-rose-200 font-bold text-xs"
                >
                  🗑️ Reset All Saved Progress
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {activeModal === 'confirm_reset' && (
        <div className="absolute inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/90 backdrop-blur-md">
          <div className="w-full max-w-sm bg-slate-900 border border-rose-500 rounded-3xl p-6 text-center shadow-2xl">
            <h3 className="text-xl font-black text-rose-400">Reset Saved Data?</h3>
            <p className="text-xs text-slate-300 mt-2">
              This will erase unlocked levels, collected artifacts, coins, and high scores.
            </p>
            <div className="grid grid-cols-2 gap-3 mt-5">
              <button
                onClick={() => setActiveModal('settings')}
                className="py-2.5 rounded-xl bg-slate-800 text-slate-200 font-bold text-xs"
              >
                Cancel
              </button>
              <button
                onClick={handleResetProgress}
                className="py-2.5 rounded-xl bg-rose-600 text-white font-bold text-xs"
              >
                Yes, Reset
              </button>
            </div>
          </div>
        </div>
      )}

      {activeModal === 'howto' && (
        <div className="absolute inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md">
          <div className="w-full max-w-lg bg-slate-900 border border-amber-400/40 rounded-3xl p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-2xl font-black text-amber-300">📖 HOW TO PLAY</h2>
              <button
                onClick={() => setActiveModal(null)}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-sm font-bold"
              >
                ✕ Close
              </button>
            </div>
            <div className="space-y-3 text-xs sm:text-sm text-slate-300 leading-relaxed">
              <p>
                <b className="text-amber-300">Quest Goal:</b> Guide <b>Arka</b> through 5 realms. In each level, unlock the Ancient Gate (via Key or Symbol Pillars), defeat the Realm Boss, claim its <b>Ancient Artifact</b>, and step into the Golden Portal.
              </p>
              <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800">
                <div className="font-bold text-sky-300 mb-1">Desktop Controls:</div>
                <ul className="space-y-1 text-xs">
                  <li>• <b>W A S D / Arrow Keys:</b> Move Arka</li>
                  <li>• <b>Shift:</b> Sprint faster across gaps</li>
                  <li>• <b>Space:</b> Jump</li>
                  <li>• <b>J:</b> Crystal Sword Slash Attack</li>
                  <li>• <b>E:</b> Activate Symbol Pillars, Open Chests & Unlock Gates</li>
                  <li>• <b>Mouse Drag / Scroll:</b> Rotate & Zoom 3D Camera</li>
                </ul>
              </div>
              <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800">
                <div className="font-bold text-emerald-300 mb-1">Android / Touch Controls:</div>
                <ul className="space-y-1 text-xs">
                  <li>• <b>Left Virtual Joystick:</b> 360° analog movement</li>
                  <li>• <b>Right Touch Area:</b> Drag finger to orbit 3D camera</li>
                  <li>• <b>JUMP / ATK / USE / RUN:</b> Multi-touch action buttons</li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      )}

      {activeModal === 'credits' && (
        <div className="absolute inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md">
          <div className="w-full max-w-md bg-slate-900 border border-amber-400/40 rounded-3xl p-6 shadow-2xl text-center">
            <h2 className="text-2xl font-black text-amber-300 mb-2">🏆 CREDITS & ARCHITECTURE</h2>
            <p className="text-xs text-slate-300 mb-4">
              Built with React, Three.js WebGL Engine, Custom 3D Swept AABB Physics, Procedural Character Rigging, and Web Audio API Synthesizer.
            </p>
            <div className="bg-slate-950/80 p-4 rounded-2xl border border-slate-800 text-xs text-left space-y-1.5 mb-5">
              <div>• <b>Hero:</b> Arka (Articulated 3D Procedural Rig)</div>
              <div>• <b>Realms:</b> Green Forest, Desert of Mystery, Frozen Mountain, Volcano Island, Lost World</div>
              <div>• <b>Save Schema:</b> LocalStorage v{SAVE_VERSION} (Validated Autosave)</div>
              <div>• <b>Total Deaths Recorded:</b> {saveData.deaths}</div>
            </div>
            <button
              onClick={() => setActiveModal(null)}
              className="w-full py-2.5 rounded-xl bg-amber-400 text-slate-950 font-black text-xs"
            >
              CLOSE
            </button>
          </div>
        </div>
      )}
    </div>
  );
}