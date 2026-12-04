"""Compare the pinned PyCryptodome KEM directly, before HPKE authentication."""
import json
from pathlib import Path

from Crypto.PublicKey import Hybrid

vectors = json.loads((Path(__file__).resolve().parents[3] / "vectors/crypto/xwing-kem.json").read_text())
ordinary = vectors["draft"][0]


def test_seed(size):
    seed = bytes.fromhex(ordinary["seed"])
    assert len(seed) == size
    return seed


key = Hybrid.generate(param_set=Hybrid.MLKEM768_X25519, randfunc=test_seed)
assert key._decaps(bytes.fromhex(ordinary["ct"])).hex() == ordinary["ss"]
assert vectors["lowOrder"]
for case in vectors["lowOrder"] + vectors["acceptedNoncanonical"]:
    try:
        secret = key._decaps(bytes.fromhex(case["ct"]))
    except ValueError as error:
        assert case["pycryptodomeDecap"] is False, case["name"]
        print(case["name"], "rejected", error)
        continue
    assert secret.hex() == case["ss"], case["name"]
    assert case["pycryptodomeDecap"] is True, case["name"]
    print(case["name"], "accepted")
