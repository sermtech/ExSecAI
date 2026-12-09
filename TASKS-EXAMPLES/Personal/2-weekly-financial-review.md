---
Status: pending
Priority: 1
Agent: financial-analyzer
Schedule: weekly Monday 18:00
Last Run: null
Catch Up: false
Max Subagents: 1
Max Steps Per Subagent: 8
Require Confirmation: true
AllowedActions: approve, reject, edit
Deliverables: weekly-financial-report.md, spending-alerts.txt
Notes: Weekly financial review with approval gate. Requires manual confirmation before storing report.
---

## Weekly Financial Review

### Description
Compile financial activity for the week, identify spending patterns, track budget vs actual, and flag any alerts requiring attention. Requires your approval before finalizing.

**What it does:**
1. Aggregates transactions from all accounts
2. Categorizes spending (food, utilities, entertainment, etc)
3. Compares against budget targets
4. Identifies unusual transactions or anomalies
5. Generates alerts for overspending categories
6. Calculates weekly savings rate

**Run Time:** Every Monday at 6:00 PM
**Requires:** Manual approval before storing

### Why This Pattern?

**Single Agent + Confirmation Gate** provides:
- Automated data aggregation (saves manual work)
- Manual review step (catches errors, prevents bad data)
- Decision point before final storage
- Complete audit trail of what was approved

### Output Format

Initial AI-generated report:

```
=== WEEKLY FINANCIAL REVIEW - Feb 3-9, 2026 ===

ACCOUNT SUMMARY:
- Checking: $4,250 (no change)
- Savings: $12,500 (+$200 from automatic transfer)
- Credit Card: $1,850 balance (due Feb 20)

SPENDING BY CATEGORY:
- Groceries: $156 (Budget: $150) - OVER by 4%
- Utilities: $89 (Budget: $120) - OK
- Entertainment: $240 (Budget: $200) - OVER by 20%
- Transportation: $92 (Budget: $100) - OK
- Dining Out: $185 (Budget: $150) - OVER by 23%

ALERTS:
- Entertainment 20% over budget (trend: 3 weeks)
- Dining out at highest level since January
- One unusual charge: $78 at "TechStore" - need clarification?

TRENDS:
- Spending increasing week-over-week: +$45 vs last week
- Savings rate this week: 3.2% (down from 5% average)

RECOMMENDATIONS:
- Review dining/entertainment spending next week
- Consider increasing entertainment budget or cutting back
- Verify TechStore charge (may be duplicate?)
```

### Confirmation Workflow

1. **Review**: Task generates draft report
2. **Confirm**: You review and approve changes
3. **Store**: Approved report saved to files
4. **Track**: Future reviews reference previous approvals

### Parameter Explanation

- **Require Confirmation: true** - Task pauses for your approval
- **AllowedActions: approve, reject, edit** - You can modify before approving
- **Agent: financial-analyzer** - Specialized for financial analysis
- **Schedule: weekly Monday 18:00** - Every Monday at 6 PM
- **Max Steps Per Subagent: 8** - Enough for multi-account analysis
- **Deliverables: two files** - Full report + alerts only

### Customization

1. Change Schedule to your preferred day/time
2. Adjust budget categories to match your spending
3. Add account connections if using different bank APIs
4. Modify alerts (e.g., increase tolerance from 20% to 30%)
5. Change AllowedActions based on who can approve

### Next Steps

1. Verify financial-analyzer agent exists or create it
2. Configure bank API access for agent
3. Set budget categories in agent config
4. Run first manual test (no schedule yet)
5. Review output format and adjust thresholds
6. Enable schedule once satisfied

### Troubleshooting

- No transaction data showing? Check API credentials
- Duplicate transactions? Verify account deduplication logic
- Alerts too aggressive? Adjust percentage thresholds
- Takes too long? Reduce Max Steps Per Subagent

---

## Implementation Checklist

- [ ] Financial-analyzer agent configured with bank API
- [ ] Budget categories match your actual spending patterns
- [ ] Thresholds for alerts are appropriate (not too strict)
- [ ] First manual run completed successfully
- [ ] Output files storing in correct location
- [ ] Approval workflow tested (approve, reject, edit)
- [ ] Schedule set to preferred day/time
- [ ] Recurring schedule enabled
