from pathlib import Path

from evaluation_support import (
    validate_dialogue_catalog,
    validate_longitudinal_catalog,
)
from interfaces.mcp.server import PUBLIC_TOOL_NAMES

PROJECT_ROOT = Path(__file__).resolve().parents[2]


def test_eval_catalogs_cover_89_dialogues_all_tools_and_three_longitudinal_cases() -> None:
    validate_dialogue_catalog(
        PROJECT_ROOT / "evals" / "phase1-dialogues.v1.json", PUBLIC_TOOL_NAMES
    )
    validate_longitudinal_catalog(PROJECT_ROOT / "evals" / "phase1-longitudinal-cases.v1.json")
