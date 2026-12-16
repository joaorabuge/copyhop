import test from 'node:test'
import assert from 'node:assert/strict'
import { trace } from '../src/index.js'

const baseline = `name: Test
on: push
jobs:
  make:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/upload-artifact@v4
        with:
          name: bundle
          path: output/
  image:
    needs: make
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/download-artifact@v4
        with:
          name: bundle
          path: output/
      - uses: docker/build-push-action@v6
        with:
          context: .
`
const literal = '{os: [linux], arch: [amd64]}'
const withMatrix = (value, job = 'image', input = baseline) =>
  input.replace('  ' + job + ':\n', '  ' + job + ':\n    strategy:\n      matrix: ' + value + '\n')
const run = (workflow, path = 'actual.txt') =>
  trace({ workflow, dockerfile: 'FROM scratch\nCOPY output/' + path + ' /sample\n', file: 'output/actual.txt' })
const hop = (result, id) => result.steps.find(s => s.id === id)
const where = (workflow, source) => workflow.split('\n').findIndex(line => line.includes(source)) + 1

test('singleton consumer matrix allows a concrete COPY diagnosis with a matrix-only platform label', () => {
  const platform = '${{ matrix.os }}/${{ matrix.arch }}'
  const workflow = withMatrix(literal).replace('context: .', 'context: .\n          platforms: ' + platform)
  const result = run(workflow, 'expected.txt')
  assert.equal(result.status, 'blocked')
  assert.equal(hop(result, 'copy').status, 'blocked')
  assert.equal(hop(result, 'copy').line, 2)
  assert.equal(hop(result, 'download').status, 'pass')
})

test('literal singleton on producer and consumer preserves a definite pass', () => {
  const result = run(withMatrix(literal, 'make', withMatrix(literal)))
  assert.equal(result.status, 'pass')
  assert.equal(hop(result, 'copy').status, 'pass')
})

test('rich or non-singleton consumer matrices point at their declaration without a speculative repair', () => {
  for (const syntax of [
    '{os: [linux, windows]}',
    '{os: [linux], arch: [amd64, arm64]}',
    '{os: []}',
    '{}',
    '{os: [[linux]]}',
    '{os: [null]}',
    '{os: ["${{ inputs.os }}"]}',
    '${{ fromJSON(needs.make.outputs.matrix) }}',
    '{os: [linux], include: [{os: windows}]}',
    '{os: [linux], exclude: [{os: linux}]}',
    '{os: [linux], Include: [{os: windows}]}'
  ]) {
    const workflow = withMatrix(syntax)
    const result = run(workflow)
    assert.equal(result.status, 'unknown', syntax)
    assert.equal(result.fix, undefined)
    assert.equal(hop(result, 'upload').status, 'pass')
    assert.equal(hop(result, 'download').code, 'matrix')
    assert.equal(hop(result, 'download').line, where(workflow, 'matrix:'))
  }
})

test('producer ambiguity is attributed to the actual producer matrix', () => {
  const workflow = withMatrix('{os: [linux, windows]}', 'make')
  const result = run(workflow)
  assert.equal(result.status, 'unknown')
  assert.equal(hop(result, 'upload').code, 'matrix')
  assert.equal(hop(result, 'upload').line, where(workflow, 'matrix:'))
  assert.equal(result.fix, undefined)
})

test('matrix-controlled producer names, conditions, and consumer paths are not inferred', () => {
  const producer = withMatrix(literal, 'make').replace('name: bundle', 'name: bundle-${{ matrix.arch }}')
  const consumer = withMatrix(literal).replace('  image:\n', '  image:\n    if: ${{ matrix.os == \'windows\' }}\n')
  const build = withMatrix(literal).replace('context: .', 'context: ${{ matrix.os }}')
  for (const workflow of [producer, consumer, build]) {
    const result = run(workflow)
    assert.equal(result.status, 'unknown')
    assert.equal(result.fix, undefined)
  }
})
