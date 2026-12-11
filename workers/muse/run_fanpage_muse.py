# Bé Bơ Fanpage Studio — Isolated Muse Wrapper (zero edits to bebe-kute-studio!)
import asyncio
import json
import os
import sys
from pathlib import Path

STUDIO_DIR = Path(os.environ.get("STUDIO_DIR") or r"c:\Users\Hung\Documents\bebe-kute-studio")
STUDIO_MUSE_DIR = STUDIO_DIR / "workers" / "muse"
if str(STUDIO_MUSE_DIR) not in sys.path:
    sys.path.insert(0, str(STUDIO_MUSE_DIR))

import run_muse_remake as base  # read-only reuse of Studio's battle-tested Muse engine

# 1. Isolate output folder strictly to bebo-fanpage-studio/output
fp_out = Path(os.environ.get("FANPAGE_OUT_DIR") or (Path(__file__).resolve().parent.parent.parent / "output"))
fp_out.mkdir(parents=True, exist_ok=True)
base.STUDIO_OUT = fp_out

# 2. Rotate visual-mutations banks by visualStyleOffset so consecutive Fanpage posts NEVER repeat the same style
try:
    offset = int(os.environ.get("FANPAGE_STYLE_OFFSET") or "0")
    banks = (base.VISUAL_MUTATIONS or {}).get("banks") or {}
    rotated_banks = {}
    for k, arr in banks.items():
        if isinstance(arr, list) and len(arr) > 1:
            shift = offset % len(arr)
            rotated_banks[k] = arr[shift:] + arr[:shift]
        else:
            rotated_banks[k] = arr
    if rotated_banks:
        base.VISUAL_MUTATIONS["banks"] = rotated_banks
except Exception:
    pass

# 3. Seed anti-duplicate caption memory with recent Fanpage captions
try:
    avoid_raw = os.environ.get("FANPAGE_AVOID_CAPTIONS") or "[]"
    avoid_list = json.loads(avoid_raw)
    if isinstance(avoid_list, list):
        base.BATCH_CAPTIONS.extend([str(x).strip() for x in avoid_list if str(x).strip()][:12])
except Exception:
    pass

if __name__ == "__main__":
    asyncio.run(base.main())
