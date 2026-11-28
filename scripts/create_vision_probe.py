from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

root = Path('/Volumes/external 4t/定制Harness项目')
out_dir = root / '.scan-output' / 'model-smoke'
out_dir.mkdir(parents=True, exist_ok=True)
image = Image.new('RGB', (960, 540), '#fff2a8')
draw = ImageDraw.Draw(image)
draw.rectangle((40, 40, 920, 500), outline='#b42318', width=12)
font = ImageFont.load_default(size=64)
draw.text((110, 150), 'VISION OK', fill='#111111', font=font)
draw.text((110, 260), 'CODE 4827', fill='#175cd3', font=font)
draw.ellipse((730, 280, 850, 400), fill='#b42318')
image.save(out_dir / 'qwen-vision-probe.png')
image.save(out_dir / 'qwen-vision-probe.jpg', quality=95)
print(out_dir / 'qwen-vision-probe.png')
