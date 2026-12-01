"""Saahayak 6-Agent Registry covering every HackFusion Agentic Capability."""

from app.agents.actions import ActionExecutorAgent, action_executor_agent
from app.agents.base import AgentSpec, BaseAgent
from app.agents.duplicate_detector import DuplicateDetectorAgent, duplicate_detector_agent
from app.agents.intake import ConversationalIntakeAgent, intake_agent
from app.agents.memory_rag import CaseMemoryRAGAgent, case_memory_agent
from app.agents.policy_gate import PolicyGateAgent, policy_gate_agent
from app.agents.predictive import PredictiveIntelligenceAgent, predictive_agent

AGENTS_LIST: tuple[BaseAgent, ...] = (
    intake_agent,
    policy_gate_agent,
    case_memory_agent,
    duplicate_detector_agent,
    predictive_agent,
    action_executor_agent,
)

AGENT_REGISTRY: dict[str, BaseAgent] = {
    agent.code_name: agent for agent in AGENTS_LIST
}


def get_agent_catalog() -> list[dict]:
    """Return ordered metadata descriptors for all 6 autonomous agents."""
    return [agent.describe() for agent in AGENTS_LIST]


__all__ = [
    "AgentSpec",
    "BaseAgent",
    "ConversationalIntakeAgent",
    "PolicyGateAgent",
    "CaseMemoryRAGAgent",
    "DuplicateDetectorAgent",
    "PredictiveIntelligenceAgent",
    "ActionExecutorAgent",
    "intake_agent",
    "policy_gate_agent",
    "case_memory_agent",
    "duplicate_detector_agent",
    "predictive_agent",
    "action_executor_agent",
    "AGENTS_LIST",
    "AGENT_REGISTRY",
    "get_agent_catalog",
]
