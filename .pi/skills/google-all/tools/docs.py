"""
Google Docs tool functions for the google-all skill.

Plain synchronous functions. Each takes a Docs API service object as first parameter.
No async, no decorators, no fallbacks. Fail fast on errors.
"""

import logging

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _extract_text_from_elements(elements, depth=0):
    """Extract text from document body elements (paragraphs, tables)."""
    if depth > 5:
        return ""
    parts = []
    for element in elements:
        if "paragraph" in element:
            paragraph = element.get("paragraph", {})
            para_elements = paragraph.get("elements", [])
            line = ""
            for pe in para_elements:
                text_run = pe.get("textRun", {})
                if text_run and "content" in text_run:
                    line += text_run["content"]
            if line.strip():
                parts.append(line)
        elif "table" in element:
            table = element.get("table", {})
            for row in table.get("tableRows", []):
                for cell in row.get("tableCells", []):
                    cell_content = cell.get("content", [])
                    cell_text = _extract_text_from_elements(cell_content, depth=depth + 1)
                    if cell_text.strip():
                        parts.append(cell_text)
    return "".join(parts)


def _process_tab_hierarchy(tab, level=0):
    """Process a tab and its nested child tabs recursively."""
    tab_text = ""
    if "documentTab" in tab:
        props = tab.get("tabProperties", {})
        tab_title = props.get("title", "Untitled Tab")
        tab_body = (
            tab.get("documentTab", {}).get("body", {}).get("content", [])
        )
        header = "\n--- TAB: %s ---\n" % tab_title
        tab_text += header + _extract_text_from_elements(tab_body)

    for child_tab in tab.get("childTabs", []):
        tab_text += _process_tab_hierarchy(child_tab, level + 1)

    return tab_text


# ---------------------------------------------------------------------------
# Tool functions
# ---------------------------------------------------------------------------

def get_document(service, document_id):
    """
    Get the full text content of a Google Doc.

    Args:
        service: Google Docs API service object.
        document_id: The document ID.

    Returns:
        dict with keys: 'document_id', 'title', 'content', 'link'.
    """
    doc = (
        service.documents()
        .get(documentId=document_id, includeTabsContent=True)
        .execute()
    )

    title = doc.get("title", "Untitled")
    parts = []

    # Main body
    body_elements = doc.get("body", {}).get("content", [])
    main_content = _extract_text_from_elements(body_elements)
    if main_content.strip():
        parts.append(main_content)

    # Tabs
    tabs = doc.get("tabs", [])
    for tab in tabs:
        tab_content = _process_tab_hierarchy(tab)
        if tab_content.strip():
            parts.append(tab_content)

    content = "".join(parts)

    link = "https://docs.google.com/document/d/%s/edit" % document_id

    return {
        "document_id": document_id,
        "title": title,
        "content": content,
        "link": link,
    }


def create_document(service, title, content=None):
    """
    Create a new Google Doc, optionally with initial content.

    Args:
        service: Google Docs API service object.
        title: Title of the new document.
        content: Optional initial text content to insert.

    Returns:
        dict with keys: 'document_id', 'title', 'link'.
    """
    doc = service.documents().create(body={"title": title}).execute()
    doc_id = doc.get("documentId")

    if content:
        requests = [{"insertText": {"location": {"index": 1}, "text": content}}]
        service.documents().batchUpdate(
            documentId=doc_id, body={"requests": requests}
        ).execute()

    link = "https://docs.google.com/document/d/%s/edit" % doc_id

    return {
        "document_id": doc_id,
        "title": title,
        "link": link,
    }


def insert_text(service, document_id, text, index=1):
    """
    Insert text at a specific position in a Google Doc.

    Args:
        service: Google Docs API service object.
        document_id: The document ID.
        text: Text to insert.
        index: Position to insert at (1-based, after section break). Defaults to 1.

    Returns:
        dict with keys: 'document_id', 'text_length', 'index', 'link'.
    """
    if index < 1:
        index = 1

    requests = [{"insertText": {"location": {"index": index}, "text": text}}]
    service.documents().batchUpdate(
        documentId=document_id, body={"requests": requests}
    ).execute()

    link = "https://docs.google.com/document/d/%s/edit" % document_id

    return {
        "document_id": document_id,
        "text_length": len(text),
        "index": index,
        "link": link,
    }


def find_and_replace(service, document_id, find_text, replace_text, match_case=False):
    """
    Find and replace text throughout a Google Doc.

    Args:
        service: Google Docs API service object.
        document_id: The document ID.
        find_text: Text to search for.
        replace_text: Text to replace with.
        match_case: Whether to match case exactly. Defaults to False.

    Returns:
        dict with keys: 'document_id', 'find_text', 'replace_text', 'occurrences_changed', 'link'.
    """
    requests = [
        {
            "replaceAllText": {
                "containsText": {"text": find_text, "matchCase": match_case},
                "replaceText": replace_text,
            }
        }
    ]

    result = (
        service.documents()
        .batchUpdate(documentId=document_id, body={"requests": requests})
        .execute()
    )

    occurrences = 0
    replies = result.get("replies", [])
    if replies:
        reply = replies[0]
        if "replaceAllText" in reply:
            occurrences = reply["replaceAllText"].get("occurrencesChanged", 0)

    link = "https://docs.google.com/document/d/%s/edit" % document_id

    return {
        "document_id": document_id,
        "find_text": find_text,
        "replace_text": replace_text,
        "occurrences_changed": occurrences,
        "link": link,
    }


def append_text(service, document_id, text):
    """
    Append text to the end of a Google Doc.

    First retrieves the document to find the end index, then inserts text there.

    Args:
        service: Google Docs API service object.
        document_id: The document ID.
        text: Text to append.

    Returns:
        dict with keys: 'document_id', 'text_length', 'index', 'link'.
    """
    doc = service.documents().get(documentId=document_id).execute()
    body = doc.get("body", {})
    content = body.get("content", [])

    # Find the end index of the document body
    end_index = 1
    if content:
        last_element = content[-1]
        end_index = last_element.get("endIndex", 1) - 1
    if end_index < 1:
        end_index = 1

    requests = [{"insertText": {"location": {"index": end_index}, "text": text}}]
    service.documents().batchUpdate(
        documentId=document_id, body={"requests": requests}
    ).execute()

    link = "https://docs.google.com/document/d/%s/edit" % document_id

    return {
        "document_id": document_id,
        "text_length": len(text),
        "index": end_index,
        "link": link,
    }
