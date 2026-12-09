"""
Google Sheets tool functions for the google-all skill.

Plain synchronous functions. Each takes a Sheets API service object as first parameter.
No async, no decorators, no fallbacks. Fail fast on errors.
"""

import json
import logging

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Tool functions
# ---------------------------------------------------------------------------

def read_values(service, spreadsheet_id, range_name):
    """
    Read cell values from a range in a Google Sheet.

    Args:
        service: Google Sheets API service object.
        spreadsheet_id: The spreadsheet ID.
        range_name: The A1 range to read (e.g., "Sheet1!A1:D10", "A1:Z100").

    Returns:
        dict with keys: 'spreadsheet_id', 'range', 'values' (2D list), 'row_count'.
    """
    result = (
        service.spreadsheets()
        .values()
        .get(spreadsheetId=spreadsheet_id, range=range_name)
        .execute()
    )

    values = result.get("values", [])
    actual_range = result.get("range", range_name)

    return {
        "spreadsheet_id": spreadsheet_id,
        "range": actual_range,
        "values": values,
        "row_count": len(values),
    }


def write_values(service, spreadsheet_id, range_name, values, value_input_option="USER_ENTERED"):
    """
    Write cell values to a range in a Google Sheet.

    Args:
        service: Google Sheets API service object.
        spreadsheet_id: The spreadsheet ID.
        range_name: The A1 range to write (e.g., "Sheet1!A1:D10").
        values: 2D list of values to write. Can be a list or a JSON string.
        value_input_option: How to interpret input - "RAW" or "USER_ENTERED".
            Defaults to "USER_ENTERED".

    Returns:
        dict with keys: 'spreadsheet_id', 'updated_range', 'updated_cells',
        'updated_rows', 'updated_columns'.
    """
    # Parse JSON string if needed
    if isinstance(values, str):
        parsed = json.loads(values)
        if not isinstance(parsed, list):
            raise ValueError("Values must be a list, got %s" % type(parsed).__name__)
        for i, row in enumerate(parsed):
            if not isinstance(row, list):
                raise ValueError("Row %d must be a list, got %s" % (i, type(row).__name__))
        values = parsed

    body = {"values": values}

    result = (
        service.spreadsheets()
        .values()
        .update(
            spreadsheetId=spreadsheet_id,
            range=range_name,
            valueInputOption=value_input_option,
            body=body,
        )
        .execute()
    )

    return {
        "spreadsheet_id": spreadsheet_id,
        "updated_range": result.get("updatedRange", range_name),
        "updated_cells": result.get("updatedCells", 0),
        "updated_rows": result.get("updatedRows", 0),
        "updated_columns": result.get("updatedColumns", 0),
    }


def get_spreadsheet(service, spreadsheet_id):
    """
    Get metadata about a spreadsheet including its sheets.

    Args:
        service: Google Sheets API service object.
        spreadsheet_id: The spreadsheet ID.

    Returns:
        dict with keys: 'spreadsheet_id', 'title', 'locale', 'sheets' (list of sheet info dicts),
        'spreadsheet_url'.
    """
    spreadsheet = (
        service.spreadsheets()
        .get(
            spreadsheetId=spreadsheet_id,
            fields="spreadsheetId,spreadsheetUrl,properties(title,locale),"
            "sheets(properties(title,sheetId,gridProperties(rowCount,columnCount)))",
        )
        .execute()
    )

    properties = spreadsheet.get("properties", {})
    title = properties.get("title", "Unknown")
    locale = properties.get("locale", "Unknown")
    sheets_raw = spreadsheet.get("sheets", [])
    spreadsheet_url = spreadsheet.get("spreadsheetUrl", "")

    sheets = []
    for sheet in sheets_raw:
        sheet_props = sheet.get("properties", {})
        grid_props = sheet_props.get("gridProperties", {})
        sheets.append({
            "title": sheet_props.get("title", "Unknown"),
            "sheetId": sheet_props.get("sheetId"),
            "rowCount": grid_props.get("rowCount"),
            "columnCount": grid_props.get("columnCount"),
        })

    return {
        "spreadsheet_id": spreadsheet_id,
        "title": title,
        "locale": locale,
        "sheets": sheets,
        "spreadsheet_url": spreadsheet_url,
    }


def create_spreadsheet(service, title, sheet_names=None):
    """
    Create a new Google Spreadsheet.

    Args:
        service: Google Sheets API service object.
        title: Title of the new spreadsheet.
        sheet_names: Optional list of sheet names to create. If not provided,
            creates one sheet with the default name.

    Returns:
        dict with keys: 'spreadsheet_id', 'title', 'spreadsheet_url', 'locale'.
    """
    spreadsheet_body = {"properties": {"title": title}}

    if sheet_names:
        spreadsheet_body["sheets"] = [
            {"properties": {"title": name}} for name in sheet_names
        ]

    spreadsheet = (
        service.spreadsheets()
        .create(
            body=spreadsheet_body,
            fields="spreadsheetId,spreadsheetUrl,properties(title,locale)",
        )
        .execute()
    )

    properties = spreadsheet.get("properties", {})

    return {
        "spreadsheet_id": spreadsheet.get("spreadsheetId"),
        "title": properties.get("title", title),
        "spreadsheet_url": spreadsheet.get("spreadsheetUrl", ""),
        "locale": properties.get("locale", "Unknown"),
    }


def clear_values(service, spreadsheet_id, range_name):
    """
    Clear all values in a range of a Google Sheet.

    Args:
        service: Google Sheets API service object.
        spreadsheet_id: The spreadsheet ID.
        range_name: The A1 range to clear (e.g., "Sheet1!A1:D10").

    Returns:
        dict with keys: 'spreadsheet_id', 'cleared_range'.
    """
    result = (
        service.spreadsheets()
        .values()
        .clear(spreadsheetId=spreadsheet_id, range=range_name)
        .execute()
    )

    return {
        "spreadsheet_id": spreadsheet_id,
        "cleared_range": result.get("clearedRange", range_name),
    }


def append_values(service, spreadsheet_id, range_name, values, value_input_option="USER_ENTERED"):
    """
    Append rows to a sheet (after the last row with data).

    Args:
        service: Google Sheets API service object.
        spreadsheet_id: The spreadsheet ID.
        range_name: The A1 range to search for a table to append to (e.g., "Sheet1!A:D").
        values: 2D list of values to append. Can be a list or a JSON string.
        value_input_option: How to interpret input - "RAW" or "USER_ENTERED".
            Defaults to "USER_ENTERED".

    Returns:
        dict with keys: 'spreadsheet_id', 'updated_range', 'updated_cells',
        'updated_rows', 'updated_columns'.
    """
    if isinstance(values, str):
        parsed = json.loads(values)
        if not isinstance(parsed, list):
            raise ValueError("Values must be a list, got %s" % type(parsed).__name__)
        values = parsed

    body = {"values": values}

    result = (
        service.spreadsheets()
        .values()
        .append(
            spreadsheetId=spreadsheet_id,
            range=range_name,
            valueInputOption=value_input_option,
            insertDataOption="INSERT_ROWS",
            body=body,
        )
        .execute()
    )

    updates = result.get("updates", {})

    return {
        "spreadsheet_id": spreadsheet_id,
        "updated_range": updates.get("updatedRange", range_name),
        "updated_cells": updates.get("updatedCells", 0),
        "updated_rows": updates.get("updatedRows", 0),
        "updated_columns": updates.get("updatedColumns", 0),
    }
