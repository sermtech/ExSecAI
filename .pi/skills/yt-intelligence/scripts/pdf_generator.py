# -*- coding: utf-8 -*-
"""
PDF generation for yt-intelligence skill using ReportLab.
Creates professional PDF documents with transcripts, summaries, and screenshots.
"""
import os
from typing import List, Dict, Any, Optional
from pathlib import Path
from datetime import datetime

from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import inch
from reportlab.lib.colors import blue, darkblue
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Image, Table, TableStyle
)
from reportlab.platypus.flowables import HRFlowable
from reportlab.lib.enums import TA_LEFT, TA_CENTER, TA_JUSTIFY

try:
    from PIL import Image as PILImage
    PIL_AVAILABLE = True
except ImportError:
    PIL_AVAILABLE = False

from unicode_utils import escape_for_pdf


class PDFGenerationError(Exception):
    """Custom exception for PDF generation errors."""
    pass


class TranscriptPDFGenerator:
    """Professional PDF generator for video transcripts and summaries."""

    def __init__(self):
        self.styles = getSampleStyleSheet()
        self._setup_custom_styles()

    def _setup_custom_styles(self):
        """Setup custom paragraph styles for professional appearance."""
        self.styles.add(ParagraphStyle(
            name='CustomTitle',
            parent=self.styles['Title'],
            fontSize=24,
            spaceAfter=30,
            textColor=darkblue,
            alignment=TA_CENTER
        ))

        self.styles.add(ParagraphStyle(
            name='Subtitle',
            parent=self.styles['Normal'],
            fontSize=14,
            spaceAfter=12,
            textColor=darkblue,
            fontName='Helvetica-Bold'
        ))

        self.styles.add(ParagraphStyle(
            name='Timestamp',
            parent=self.styles['Normal'],
            fontSize=9,
            textColor=blue,
            fontName='Helvetica-Bold',
            spaceAfter=0,
            spaceBefore=0,
            alignment=TA_CENTER,
            leading=11
        ))

        self.styles.add(ParagraphStyle(
            name='TranscriptText',
            parent=self.styles['Normal'],
            fontSize=10,
            spaceAfter=0,
            spaceBefore=0,
            alignment=TA_LEFT,
            leftIndent=0,
            leading=12
        ))

        self.styles.add(ParagraphStyle(
            name='Summary',
            parent=self.styles['Normal'],
            fontSize=11,
            spaceAfter=10,
            alignment=TA_JUSTIFY,
            leftIndent=5,
            rightIndent=5,
            fontName='Helvetica'
        ))

    def generate_pdf(
        self,
        video_id: str,
        title: str,
        transcript: List[Dict[str, Any]],
        summary: Optional[str] = None,
        output_path: str = "output.pdf",
        include_screenshots: bool = False,
        include_clickable_links: bool = True,
        channel_name: Optional[str] = None,
    ) -> str:
        """
        Generate comprehensive PDF with transcript and optional summary.

        Args:
            video_id: YouTube video ID
            title: Video title
            transcript: List of transcript items with keys:
                - timestamp_seconds (int/float)
                - timestamp_formatted (str, e.g. "1:23:45")
                - text (str)
                - screenshot_path (str, optional)
            summary: Optional AI-generated summary text
            output_path: Output file path
            include_screenshots: Whether to embed screenshots
            include_clickable_links: Whether to make timestamps clickable
            channel_name: Optional channel name for header

        Returns:
            Path to generated PDF file

        Raises:
            PDFGenerationError: If PDF generation fails
        """
        try:
            Path(output_path).parent.mkdir(parents=True, exist_ok=True)

            doc = SimpleDocTemplate(
                output_path,
                pagesize=A4,
                rightMargin=50,
                leftMargin=50,
                topMargin=50,
                bottomMargin=50
            )

            content = []

            # Header
            content.extend(self._build_header(video_id, title, channel_name))

            # Summary section
            if summary:
                content.extend(self._build_summary_section(summary))

            # Transcript section
            content.extend(self._build_transcript_section(
                video_id, transcript, include_screenshots, include_clickable_links
            ))

            # Footer
            content.extend(self._build_footer())

            doc.build(content)
            return output_path

        except Exception as e:
            raise PDFGenerationError(f"Failed to generate PDF: {str(e)}")

    def _build_header(self, video_id: str, title: str, channel_name: Optional[str] = None) -> List:
        """Build PDF header section."""
        content = []

        safe_title = escape_for_pdf(title)
        content.append(Paragraph(safe_title, self.styles['CustomTitle']))
        content.append(Spacer(1, 20))

        video_info_data = [
            ['Video ID:', video_id],
            ['YouTube URL:', f'https://www.youtube.com/watch?v={video_id}'],
            ['Generated:', datetime.now().strftime('%Y-%m-%d %H:%M:%S')],
        ]
        if channel_name:
            video_info_data.insert(0, ['Channel:', escape_for_pdf(channel_name)])

        video_info_table = Table(video_info_data, colWidths=[1.5 * inch, 4 * inch])
        video_info_table.setStyle(TableStyle([
            ('TEXTCOLOR', (0, 0), (0, -1), darkblue),
            ('FONTNAME', (0, 0), (0, -1), 'Helvetica-Bold'),
            ('FONTNAME', (1, 0), (1, -1), 'Helvetica'),
            ('FONTSIZE', (0, 0), (-1, -1), 10),
            ('ALIGN', (0, 0), (-1, -1), 'LEFT'),
            ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
        ]))

        content.append(video_info_table)
        content.append(Spacer(1, 20))
        content.append(HRFlowable(width="100%", thickness=1, lineCap='round', color=darkblue))
        content.append(Spacer(1, 20))

        return content

    def _build_summary_section(self, summary: str) -> List:
        """Build summary section with proper paragraph formatting."""
        content = []

        content.append(Paragraph("AI Summary", self.styles['Subtitle']))
        content.append(Spacer(1, 10))

        summary_paragraphs = [p.strip() for p in summary.split('\n\n') if p.strip()]

        if summary_paragraphs:
            for para_text in summary_paragraphs:
                safe_text = escape_for_pdf(para_text)
                summary_para = Paragraph(safe_text, self.styles['Summary'])
                content.append(summary_para)
                content.append(Spacer(1, 12))
        else:
            safe_text = escape_for_pdf(summary)
            summary_para = Paragraph(safe_text, self.styles['Summary'])
            content.append(summary_para)

        content.append(Spacer(1, 20))
        content.append(HRFlowable(width="100%", thickness=1, lineCap='round', color=darkblue))
        content.append(Spacer(1, 20))

        return content

    def _build_transcript_section(
        self,
        video_id: str,
        transcript: List[Dict[str, Any]],
        include_screenshots: bool,
        include_clickable_links: bool,
    ) -> List:
        """Build transcript section with timestamps in two-column table layout."""
        content = []

        if not transcript:
            return content

        content.append(Paragraph("Transcript", self.styles['Subtitle']))
        content.append(Spacer(1, 10))

        table_data = []

        for item in transcript:
            timestamp_seconds = item.get('timestamp_seconds', 0)
            timestamp_formatted = item.get('timestamp_formatted', '00:00:00')
            text = item.get('text', '')
            screenshot_path = item.get('screenshot_path')

            # Timestamp with optional clickable link
            if include_clickable_links:
                youtube_url = f"https://www.youtube.com/watch?v={video_id}&amp;t={timestamp_seconds}s"
                timestamp_text = f'<a href="{youtube_url}" color="blue">{timestamp_formatted}</a>'
            else:
                timestamp_text = timestamp_formatted

            timestamp_para = Paragraph(timestamp_text, self.styles['Timestamp'])
            safe_text = escape_for_pdf(text)
            text_para = Paragraph(safe_text, self.styles['TranscriptText'])

            table_data.append([timestamp_para, text_para])

            # Handle screenshots
            if include_screenshots and screenshot_path and os.path.exists(screenshot_path):
                if table_data:
                    table = self._create_transcript_table(table_data)
                    content.append(table)
                    table_data = []

                    try:
                        target_width = 4.5 * inch
                        if PIL_AVAILABLE:
                            with PILImage.open(screenshot_path) as pil_img:
                                orig_width, orig_height = pil_img.size
                                aspect_ratio = orig_width / orig_height
                                target_height = target_width / aspect_ratio
                        else:
                            target_height = target_width / (16 / 9)

                        img = Image(screenshot_path, width=target_width, height=target_height)
                        content.append(Spacer(1, 6))
                        content.append(img)
                        content.append(Spacer(1, 6))
                    except Exception as e:
                        print(f"Warning: Could not embed screenshot {screenshot_path}: {str(e)}")

        # Remaining rows
        if table_data:
            table = self._create_transcript_table(table_data)
            content.append(table)

        content.append(Spacer(1, 10))
        return content

    def _create_transcript_table(self, table_data: List) -> Table:
        """Create a styled transcript table from row data."""
        table = Table(table_data, colWidths=[0.8 * inch, 5.5 * inch])
        table.setStyle(TableStyle([
            ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('ALIGN', (0, 0), (0, -1), 'CENTER'),
            ('ALIGN', (1, 0), (1, -1), 'LEFT'),
            ('FONTNAME', (0, 0), (0, -1), 'Helvetica-Bold'),
            ('FONTSIZE', (0, 0), (0, -1), 9),
            ('TEXTCOLOR', (0, 0), (0, -1), blue),
            ('FONTNAME', (1, 0), (1, -1), 'Helvetica'),
            ('FONTSIZE', (1, 0), (1, -1), 10),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 0),
            ('TOPPADDING', (0, 0), (-1, -1), 0),
            ('LEFTPADDING', (0, 0), (0, -1), 2),
            ('RIGHTPADDING', (0, 0), (0, -1), 2),
            ('LEFTPADDING', (1, 0), (1, -1), 4),
            ('RIGHTPADDING', (1, 0), (1, -1), 2),
        ]))
        return table

    def _build_footer(self) -> List:
        """Build PDF footer."""
        content = []
        content.append(Spacer(1, 20))
        content.append(HRFlowable(width="100%", thickness=1, lineCap='round', color=darkblue))
        content.append(Spacer(1, 10))
        footer_text = "Generated by yt-intelligence - YouTube Content Intelligence Skill"
        footer_para = Paragraph(footer_text, self.styles['Normal'])
        content.append(footer_para)
        return content


def create_professional_pdf(
    video_id: str,
    title: str,
    transcript: List[Dict[str, Any]],
    summary: Optional[str] = None,
    output_path: str = "output.pdf",
    include_screenshots: bool = False,
    include_clickable_links: bool = True,
    channel_name: Optional[str] = None,
) -> str:
    """
    Convenience function to create a professional PDF.

    Args:
        video_id: YouTube video ID
        title: Video title
        transcript: List of transcript items
        summary: Optional AI summary
        output_path: Output file path
        include_screenshots: Embed screenshots
        include_clickable_links: Make timestamps clickable
        channel_name: Optional channel name

    Returns:
        Path to generated PDF file
    """
    generator = TranscriptPDFGenerator()
    return generator.generate_pdf(
        video_id=video_id,
        title=title,
        transcript=transcript,
        summary=summary,
        output_path=output_path,
        include_screenshots=include_screenshots,
        include_clickable_links=include_clickable_links,
        channel_name=channel_name,
    )
