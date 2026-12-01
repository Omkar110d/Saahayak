"""Shared base contract and metadata specification for Saahayak's 6 autonomous agents."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any


@dataclass(frozen=True)
class AgentSpec:
    """Metadata describing one of the 6 core HackFusion agentic capabilities."""

    agent_id: str
    code_name: str
    display_name: str
    capability: str
    tagline: str
    description: str
    tools: tuple[str, ...]

    def to_dict(self) -> dict[str, Any]:
        payload = asdict(self)
        payload["tools"] = list(self.tools)
        return payload


class BaseAgent:
    """Minimal uniform base class implemented by all 6 specialized grievance agents."""

    spec: AgentSpec

    @property
    def agent_id(self) -> str:
        return self.spec.agent_id

    @property
    def code_name(self) -> str:
        return self.spec.code_name

    @property
    def display_name(self) -> str:
        return self.spec.display_name

    def describe(self) -> dict[str, Any]:
        return self.spec.to_dict()

    def run(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError(f"{self.__class__.__name__}.run() must be implemented")
