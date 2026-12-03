"""Writes assets/audio/music.wav (shipped as music.mp3): the original music bed for the example video.

A soft pad, a plucked arpeggio and a light pulse at 96 BPM, synthesised from scratch so there is
nothing to license. Needs numpy and soundfile. Run from apps/video: python scripts/make-music.py
"""
import numpy as np
import soundfile as sf

SR = 44100
LENGTH = 43.6
BPM = 96
BEAT = 60 / BPM
BAR = 4 * BEAT

# Fmaj7, Am7, Cmaj7, G6: two bars each, repeated.
CHORDS = [
    (41, [53, 57, 60, 64]),
    (45, [57, 60, 64, 67]),
    (36, [55, 60, 64, 71]),
    (43, [55, 59, 62, 64]),
]


def hz(note):
    return 440.0 * 2 ** ((note - 69) / 12)


def lowpass(x, cutoff):
    """One-pole low-pass, run twice for a gentler top end."""
    a = np.exp(-2 * np.pi * cutoff / SR)
    for _ in range(2):
        y = np.empty_like(x)
        acc = 0.0
        for i, v in enumerate(x):
            acc = (1 - a) * v + a * acc
            y[i] = acc
        x = y
    return x


n = int(SR * LENGTH)
t = np.arange(n) / SR
left = np.zeros(n)
right = np.zeros(n)


def add(buf_l, buf_r, start, sig, pan=0.0):
    i = int(start * SR)
    if i >= n:
        return
    sig = sig[: n - i]
    buf_l[i : i + len(sig)] += sig * (1 - pan) / 2 * 2 ** 0.5
    buf_r[i : i + len(sig)] += sig * (1 + pan) / 2 * 2 ** 0.5


def pad(note, dur):
    tt = np.arange(int(dur * SR)) / SR
    f = hz(note)
    sig = sum(np.sin(2 * np.pi * f * d * tt) for d in (0.996, 1.0, 1.004)) / 3
    sig += 0.25 * np.sin(2 * np.pi * 2 * f * tt)
    env = np.minimum(tt / 1.2, 1) * np.minimum((dur - tt) / 1.0, 1)
    return sig * np.clip(env, 0, 1)


def pluck(note, dur=0.9):
    tt = np.arange(int(dur * SR)) / SR
    f = hz(note)
    sig = np.sin(2 * np.pi * f * tt) + 0.4 * np.sin(2 * np.pi * 2 * f * tt) * np.exp(-tt * 9)
    return sig * np.exp(-tt * 5.5) * np.minimum(tt / 0.004, 1)


def kick():
    tt = np.arange(int(0.28 * SR)) / SR
    phase = 2 * np.pi * (48 * tt + (110 - 48) * (1 - np.exp(-tt * 28)) / 28)
    return np.sin(phase) * np.exp(-tt * 13)


def tick():
    tt = np.arange(int(0.05 * SR)) / SR
    return np.sin(2 * np.pi * 6200 * tt) * np.exp(-tt * 110)


pad_l, pad_r = np.zeros(n), np.zeros(n)
arp_l, arp_r = np.zeros(n), np.zeros(n)
bars = int(np.ceil(LENGTH / BAR))
for bar in range(0, bars, 2):
    root, notes = CHORDS[(bar // 2) % len(CHORDS)]
    start = bar * BAR
    for k, note in enumerate(notes):
        add(pad_l, pad_r, start, pad(note, 2 * BAR + 0.8) * 0.16, pan=(-0.5, 0.5, -0.2, 0.2)[k])
    add(pad_l, pad_r, start, pad(root, 2 * BAR + 0.8) * 0.3)
    # The arpeggio enters with the first example and thins out for the closing card.
    if 3.0 <= start < 39.0:
        order = [0, 2, 1, 3, 2, 1, 3, 2]
        for step in range(16):
            note = notes[order[step % 8]] + (12 if step % 8 in (3, 6) else 0)
            when = start + step * BEAT / 2
            add(arp_l, arp_r, when, pluck(note) * 0.2, pan=0.35 if step % 2 else -0.35)

# Echo on the arpeggio: dotted eighth, three repeats.
delay = int(0.75 * BEAT * SR)
for buf in (arp_l, arp_r):
    for rep, gain in ((1, 0.38), (2, 0.18), (3, 0.08)):
        buf[delay * rep :] += buf[: n - delay * rep] * gain / (1 + 0.38 * (rep > 1))

drum = np.zeros(n)
beats = int(LENGTH / BEAT)
for b in range(beats):
    when = b * BEAT
    if 10.0 <= when < 39.0 and b % 2 == 0:
        add(drum, np.zeros(n), when, kick() * 0.5)
    if 10.0 <= when < 39.0:
        add(drum, np.zeros(n), when + BEAT / 2, tick() * 0.05)

left = lowpass(pad_l, 1800) + lowpass(arp_l, 4200) + drum
right = lowpass(pad_r, 1800) + lowpass(arp_r, 4200) + drum
mix = np.stack([left, right], axis=1)
fade = np.minimum(t / 1.5, 1) * np.minimum((LENGTH - t) / 2.5, 1)
mix *= np.clip(fade, 0, 1)[:, None]
mix = np.tanh(mix * 1.1) / np.max(np.abs(np.tanh(mix * 1.1))) * 0.8
sf.write("assets/audio/music.wav", mix, SR, subtype="PCM_16")  # then: ffmpeg -i assets/audio/music.wav -b:a 192k assets/audio/music.mp3
print("wrote assets/audio/music.wav", round(LENGTH, 1), "s")
