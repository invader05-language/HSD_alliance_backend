import 'reflect-metadata'
import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'
import { describe, expect, it } from 'vitest'
import { CreateProjectDto } from '../src/projects/dto/project.dto'

const CANONICAL_CATEGORIES = ['CAMPUS_SERVICE', 'AI_APPLICATION', 'SMART_HARDWARE', 'INDUSTRY_DIGITALIZATION'] as const

function createPayload(category: string) {
  return {
    expectedVersion: 0,
    centerId: 'f7bf5579-0f43-4fe1-bd7c-21cd5b87c502',
    slug: `project-${category.toLowerCase().replaceAll('_', '-')}`,
    title: 'Real Baize project',
    category,
    year: '2026',
    description: 'Real project description',
    achievement: 'Real project outcome',
    projectStage: 'In continuous development',
    challenge: 'Real project challenge',
    solution: 'Real project solution',
    memberPersonIds: ['33e79b1d-8ef3-4865-85ea-5b6bd3ac043f', 'f7bf5579-0f43-4fe1-bd7c-21cd5b87c502'],
  }
}

async function validateCreateProject(input: Record<string, unknown>) {
  return validate(plainToInstance(CreateProjectDto, input), { whitelist: true, forbidNonWhitelisted: true })
}

describe('Baize project API creation contract', () => {
  it.each(CANONICAL_CATEGORIES)('accepts %s with project members and no technologies or manual member count', async (category) => {
    expect(await validateCreateProject(createPayload(category))).toEqual([])
  })

  it('reports the legacy AI category on the category field', async () => {
    const errors = await validateCreateProject(createPayload('AI'))

    expect(errors.some((error) => error.property === 'category')).toBe(true)
  })
})
