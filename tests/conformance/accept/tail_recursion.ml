let sum n =
  let rec go i acc = if i > n then acc else go (i + 1) (acc + i) in
  go 1 0
let () = print_int (sum 1000); print_newline ()
let rec count_down n = if n = 0 then "done" else count_down (n - 1)
let () = print_endline (count_down 2000)
