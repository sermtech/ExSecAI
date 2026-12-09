"""AI summary generation using any OpenAI-compatible API.

Supports LM Studio, Ollama, OpenRouter, OpenAI, and any other
service implementing the OpenAI chat completions API.
"""
import logging
import requests

logger = logging.getLogger(__name__)

DEFAULT_API_URL = "http://localhost:1234/v1"


def detect_model(api_url=DEFAULT_API_URL, api_key=None):
    """Auto-detect the loaded model from the API.

    Args:
        api_url: Base API URL (e.g., http://localhost:1234/v1)
        api_key: Optional API key

    Returns:
        Model ID string

    Raises:
        RuntimeError: If model detection fails
    """
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    url = f"{api_url.rstrip('/')}/models"
    response = requests.get(url, headers=headers, timeout=10)
    response.raise_for_status()

    data = response.json()
    models = data.get("data", [])
    if not models:
        raise RuntimeError("No models available at the API endpoint")

    return models[0].get("id", "unknown")


def generate_summary(
    text,
    api_url=DEFAULT_API_URL,
    model=None,
    prompt_template="Summarize the following video transcript comprehensively.",
    batch_size=30000,
    max_tokens=4000,
    api_key=None,
    temperature=0.7,
):
    """Generate AI summary of text using OpenAI-compatible API.

    Splits large texts into word batches and summarizes each batch.

    Args:
        text: Full transcript text to summarize
        api_url: Base API URL (e.g., http://localhost:1234/v1)
        model: Model name (None = auto-detect)
        prompt_template: Summary prompt template
        batch_size: Words per batch
        max_tokens: Max tokens per response
        api_key: Optional API key
        temperature: Generation temperature

    Returns:
        Summary text string

    Raises:
        RuntimeError: If summary generation fails
    """
    if not text:
        raise ValueError("No text provided for summarization")

    # Auto-detect model if not specified
    if not model:
        model = detect_model(api_url, api_key)
        logger.info("Auto-detected model: %s", model)

    batch_size = int(batch_size)
    max_tokens = int(max_tokens)

    words = text.split()
    batches = [words[i:i + batch_size] for i in range(0, len(words), batch_size)]

    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    completions_url = f"{api_url.rstrip('/')}/chat/completions"

    summary_segments = []
    for i, batch in enumerate(batches):
        batch_text = ' '.join(batch)
        prompt = f"{prompt_template}\n\nVideo transcript part {i + 1} of {len(batches)}: {batch_text}"

        logger.info("Sending batch %d/%d to AI (%d words)...", i + 1, len(batches), len(batch))

        response = requests.post(
            completions_url,
            json={
                "model": model,
                "messages": [{"role": "user", "content": prompt}],
                "temperature": temperature,
                "max_tokens": max_tokens
            },
            headers=headers,
            timeout=300  # 5 min timeout per batch
        )
        response.raise_for_status()

        summary = response.json()['choices'][0]['message']['content']
        summary_segments.append(summary)
        logger.info("Batch %d/%d complete", i + 1, len(batches))

    return '\n\n'.join(summary_segments)


def format_transcript_with_llm(
    transcript_text,
    api_url=DEFAULT_API_URL,
    model=None,
    batch_size=30000,
    max_tokens=4000,
    api_key=None,
):
    """Format raw transcript text with LLM for better readability.

    Adds punctuation, capitalization, and paragraph breaks without changing content.

    Args:
        transcript_text: Raw transcript text
        api_url: Base API URL
        model: Model name (None = auto-detect)
        batch_size: Words per batch
        max_tokens: Max tokens per response
        api_key: Optional API key

    Returns:
        Formatted transcript text

    Raises:
        RuntimeError: If formatting fails
    """
    if not transcript_text:
        raise ValueError("No transcript text provided")

    if not model:
        model = detect_model(api_url, api_key)

    prompt = """You are a transcript formatter. Your task is to format raw video transcript text into clean, readable paragraphs.

RULES:
1. Add proper punctuation (periods, commas, question marks)
2. Add proper capitalization
3. Create logical paragraph breaks when topics or speakers change
4. DO NOT change any words - preserve ALL original content exactly
5. DO NOT summarize or remove anything
6. DO NOT add any commentary or explanations

Format the following transcript:"""

    batch_size = int(batch_size)
    max_tokens = int(max_tokens)

    words = transcript_text.split()
    batches = [words[i:i + batch_size] for i in range(0, len(words), batch_size)]

    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    completions_url = f"{api_url.rstrip('/')}/chat/completions"

    formatted_segments = []
    for i, batch in enumerate(batches):
        batch_text = ' '.join(batch)
        full_prompt = f"{prompt}\n\n{batch_text}"

        logger.info("Formatting transcript batch %d/%d...", i + 1, len(batches))

        response = requests.post(
            completions_url,
            json={
                "model": model,
                "messages": [{"role": "user", "content": full_prompt}],
                "temperature": 0.3,
                "max_tokens": max_tokens
            },
            headers=headers,
            timeout=300
        )
        response.raise_for_status()

        formatted = response.json()['choices'][0]['message']['content']
        formatted_segments.append(formatted)
        logger.info("Batch %d/%d formatted", i + 1, len(batches))

    return '\n\n'.join(formatted_segments)
