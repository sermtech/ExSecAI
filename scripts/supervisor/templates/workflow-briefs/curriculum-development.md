# Project: Curriculum Development

## Overview
Systematic curriculum development from needs analysis through content creation and piloting.

## Objectives
- Conduct learner needs analysis
- Design aligned learning objectives and assessments
- Create comprehensive learning materials
- Pilot and refine based on feedback

## Agents
### Instructional Designer
Role: Expert in learning theory, curriculum design, and assessment

### Content Developer
Role: Creates engaging educational materials, activities, and multimedia content

### Assessment Specialist
Role: Designs valid, reliable assessments aligned with learning objectives

## Skills
- research-master
- presentation-designer

## Phases

### Phase 1: Needs Analysis
#### Branches
- **Learner Assessment**: Profile target learners, prior knowledge, and learning styles (Agent: Instructional Designer, Iterations: 10)
- **Subject Matter Review**: Review current subject matter standards and best practices (Agent: Instructional Designer, Iterations: 12)
- **Standards Alignment**: Map curriculum to relevant educational standards (Agent: Instructional Designer, Iterations: 8)
#### Gate: Scope Defined
- Criteria: Learner profiles documented with evidence
- Criteria: Subject matter scope clearly bounded
- Criteria: Standards alignment matrix complete
- On Fail: retry_branch
- Max Retries: 2

### Phase 2: Design
#### Branches
- **Learning Objectives**: Write measurable learning objectives using Bloom's taxonomy (Agent: Instructional Designer, Iterations: 10)
- **Assessment Design**: Design formative and summative assessments (Agent: Assessment Specialist, Iterations: 10)
- **Lesson Sequencing**: Create logical lesson sequence with scaffolding (Agent: Instructional Designer, Iterations: 10)
#### Gate: Pedagogical Review
- Criteria: All objectives are measurable (using action verbs)
- Criteria: Assessments aligned to objectives (backward design)
- Criteria: Lesson sequence shows clear progression
- On Fail: retry_branch
- Max Retries: 2

### Phase 3: Content Creation
#### Branches
- **Lesson Materials**: Create teacher guides and student materials (Agent: Content Developer, Iterations: 15)
- **Activities and Labs**: Design hands-on activities and practice exercises (Agent: Content Developer, Iterations: 12)
- **Multimedia Resources**: Create or curate multimedia learning resources (Agent: Content Developer, Iterations: 10)
- **Assessment Items**: Write assessment questions and rubrics (Agent: Assessment Specialist, Iterations: 10)
#### Gate: Quality Check
- Criteria: All lessons have teacher guide and student materials
- Criteria: Activities engage multiple learning styles
- Criteria: Assessment items cover all objectives
- On Fail: retry_branch
- Max Retries: 2

### Phase 4: Pilot and Refine
#### Branches
- **Pilot Plan**: Design pilot implementation plan (Agent: Instructional Designer, Iterations: 8)
- **Feedback Analysis**: Create feedback instruments and analyze pilot results (Agent: Assessment Specialist, Iterations: 10)
- **Revisions**: Revise materials based on pilot feedback (Agent: Content Developer, Iterations: 10)
- **Final Package**: Compile final curriculum package (Agent: Content Developer, Iterations: 8)
#### Gate: Approval
- Criteria: Pilot feedback collected and analyzed
- Criteria: Major issues addressed in revisions
- Criteria: Final package is complete and organized
- On Fail: retry_branch
- Max Retries: 1
