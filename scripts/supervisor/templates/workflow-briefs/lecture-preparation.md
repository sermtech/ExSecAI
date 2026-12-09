# Project: Lecture Preparation and Ministry Package

## Overview
Complete lecture preparation workflow including biblical research, content creation, supporting materials, and final packaging.

## Objectives
- Produce a doctrinally sound, well-researched lecture
- Create supporting materials for all age groups
- Generate presentation and communication materials
- Package everything into a complete ministry toolkit

## Constraints
- All content must be doctrinally sound
- Materials must be age-appropriate for each audience
- Visual materials must be consistent with ministry branding

## Agents
### Biblical Scholar
Role: Expert in biblical commentary, theology, and hermeneutics

### Content Creator
Role: Skilled writer who creates engaging religious educational content for all age groups

### Design Specialist
Role: Creates visually compelling presentations and marketing materials

### Editor
Role: Reviews all materials for doctrinal accuracy, clarity, and consistency

## Skills
- research-master
- presentation-designer

## Phases

### Phase 1: Research
#### Branches
- **Biblical Commentary**: Deep exegetical study of the passage with commentaries (Agent: Biblical Scholar, Iterations: 15)
- **Theological Themes**: Identify and explore key theological themes and cross-references (Agent: Biblical Scholar, Iterations: 12)
- **Congregation Context**: Research congregation needs and current events for application (Agent: Biblical Scholar, Iterations: 8)
#### Gate: Doctrinal Soundness
- Criteria: Exegesis covers original language, context, and key commentaries
- Criteria: Theological themes connected to broader biblical narrative
- Criteria: Applications relevant to congregation context
- On Fail: retry_branch
- Max Retries: 2

### Phase 2: Content Creation
#### Branches
- **Lecture Draft**: Write the full lecture manuscript with illustrations (Agent: Content Creator, Iterations: 15)
- **Children Quiz**: Create interactive children's Bible quiz in HTML format (Agent: Content Creator, Iterations: 10)
- **Teen Activities**: Design teen engagement activities in HTML format (Agent: Content Creator, Iterations: 10)
- **Study Guide**: Write adult small group discussion guide (Agent: Content Creator, Iterations: 10)
#### Gate: Content Review
- Criteria: Lecture has clear structure (intro, 3 points, application, conclusion)
- Criteria: Children's quiz is age-appropriate and interactive
- Criteria: Teen activities engage critical thinking
- Criteria: Study guide has discussion questions for each section
- On Fail: retry_branch
- Max Retries: 2

### Phase 3: Materials
#### Branches
- **Presentation Slides**: Create lecture presentation slides in HTML format (Agent: Design Specialist, Iterations: 10)
- **Bulletin Handout**: Design worship bulletin insert (Agent: Design Specialist, Iterations: 8)
- **Social Media**: Create social media announcement graphics and text (Agent: Design Specialist, Iterations: 8)
- **Email Announcement**: Write congregation email announcement (Agent: Content Creator, Iterations: 5)
#### Gate: Brand Consistency
- Criteria: All materials use consistent visual theme
- Criteria: Key scripture references appear in all materials
- Criteria: Social media content optimized for each platform
- On Fail: retry_branch
- Max Retries: 1

### Phase 4: Final Package
#### Branches
- **Index and Compile**: Create master index of all deliverables and compile final package (Agent: Editor, Iterations: 8)
#### Gate: Completeness
- Criteria: All deliverables present and accessible
- Criteria: No broken links or references
- Criteria: Package ready for distribution
- On Fail: retry_branch
- Max Retries: 1
