# 第三方声明 / Third-Party Notices

大肥鱼的对话界面基于 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)（commit cdf9617，MIT 许可证）修改而来；
Windows 和 Mac 版的「DSH 引擎」在用户设备上按需安装官方发布的 [@deepseek-ai/dsh](https://github.com/deepseek-ai/deepseek-harness)（MIT 许可证），
大肥鱼不修改、不重新分发这个安装包。智能体模式的工具设计参考了 DeepSeek Harness 的公开文档。

下面几个文件移植自 [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)（标签 dsh-v0.3.0-rc.4，MIT 许可证），有改动：

- `src/services/markdown/cjkStrong.ts`：中文标点旁边的加粗
- `src/services/speech/segments.ts`、`src/services/speech/speechText.ts`：朗读的分段和正文整理
- `scripts/tests/read-aloud.test.mjs`：以上两个文件的测试用例

`src/services/markdown/dollarMath.ts` 里区分价格和公式的规则也来自这个项目。

其余第三方依赖遵循各自的许可证，详见各依赖包。

## deepseek-ai/chat-demo 和 deepseek-ai/deepseek-harness

两个项目的许可证内容相同：

```
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```
