import sys
from PIL import Image
src, dst, box = sys.argv[1], sys.argv[2], [int(x) for x in sys.argv[3].split(',')]
im = Image.open(src).crop(box)
im.save(dst)
print(dst, im.size)
