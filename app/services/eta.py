"""How long a report takes, in words, for mails ("about 30 minutes",
"about 48 hours"). The minutes come from Settings.report_eta_minutes.
Whole hours and days, rounded down; the dashboard's etaText
(frontend AnalysisCountdown.tsx) says exactly the same."""


def eta_text(minutes: int) -> str:
    if minutes < 120:
        return f"about {minutes} minutes"
    hours = minutes // 60
    if hours <= 72:
        return f"about {hours} hours"
    return f"about {hours // 24} days"
