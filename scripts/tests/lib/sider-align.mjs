// 侧边栏底部的对齐检查：右边余额的金额行和左边「设置」两个字在同一高度，小字「余额」在金额正上方、右边对齐。
// 网页端到端测试（电脑 / iPhone 宽度）、安卓模拟器测试、Windows / Mac 桌面版测试共用，各端用各自真实的系统字体量。
import assert from 'node:assert/strict'

/** 量出侧边栏底部各部分的位置（文字按字形所在的范围量，不按按钮外框）；label 用于日志和出错信息 */
export const checkSiderBottomAlign = async (page, label) => {
  await page.locator('[data-testid="sider-balance"]').waitFor({ timeout: 30_000 })
  const m = await page.evaluate(() => {
    const balance = document.querySelector('[data-testid="sider-balance"]')
    // 余额按钮外面包着提示框的 <span style="display: contents">，往上找到同时放着「设置」按钮的那一行
    let row = balance.parentElement
    const otherButton = () =>
      [...row.querySelectorAll('button')].find((button) => button !== balance)
    while (!otherButton()) {
      row = row.parentElement
    }
    const settings = otherButton()
    const box = (rect) => ({
      top: rect.top,
      bottom: rect.bottom,
      right: rect.right,
      center: (rect.top + rect.bottom) / 2,
    })
    const text = (element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      return box(range.getBoundingClientRect())
    }
    const [balanceLabel, balanceValue] = balance.querySelectorAll('span')
    const settingsSpans = settings.querySelectorAll('span')
    return {
      row: box(row.getBoundingClientRect()),
      settingsButton: box(settings.getBoundingClientRect()),
      settingsText: text(settingsSpans[settingsSpans.length - 1]),
      balanceButton: box(balance.getBoundingClientRect()),
      balanceLabel: text(balanceLabel),
      balanceValue: text(balanceValue),
      texts: [
        settingsSpans[settingsSpans.length - 1].textContent,
        balanceLabel.textContent,
        balanceValue.textContent,
      ],
    }
  })
  const round = (value) => Math.round(value * 10) / 10
  console.log(
    `  ${label} 侧边栏底部：「${m.texts[0]}」中线 ${round(m.settingsText.center)}，金额「${m.texts[2]}」中线 ${round(m.balanceValue.center)}；` +
      `「${m.texts[1]}」右边 ${round(m.balanceLabel.right)}，金额右边 ${round(m.balanceValue.right)}；` +
      `按钮中线 设置 ${round(m.settingsButton.center)} / 余额 ${round(m.balanceButton.center)}`
  )
  const near = (a, b, tolerance, what) =>
    assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${what}（${round(a)} 和 ${round(b)}）`)
  near(m.balanceValue.center, m.settingsText.center, 1.5, '余额金额行和「设置」不在同一高度')
  near(m.balanceLabel.right, m.balanceValue.right, 1, '「余额」小字和金额右边没对齐')
  near(m.balanceButton.center, m.settingsButton.center, 1.5, '余额按钮和设置按钮的中线不一致')
  assert.ok(m.balanceLabel.bottom <= m.balanceValue.top + 1, `${label}: 「余额」小字压到了金额上`)
  assert.ok(
    m.balanceButton.top >= m.row.top - 0.5 && m.balanceButton.bottom <= m.row.bottom + 0.5,
    `${label}: 余额按钮超出了侧边栏底部这一行`
  )
  return m
}
